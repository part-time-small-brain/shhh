import { createServer, type IncomingMessage } from 'node:http'
import { loadPhoenixAccounts, type PhoenixAccounts, poolKeys, type UserAccount, userAccount } from '@nameless/sdk'
import { type Address, address, createKeyPairSignerFromBytes, createSolanaRpc, createSolanaRpcSubscriptions } from '@solana/kit'
import { type Clients, rpcChain, watchUsers } from './chain.ts'
import { CROWD_WINDOW_MS, crowdTracker } from './crowd.ts'
import { tick } from './liquidator.ts'
import { clientIp, koraClient, sponsorService } from './sponsor.ts'

const port = Number(process.env.PORT ?? 8787)
const MAX_BODY_BYTES = 16_384
const PHOENIX_REFRESH_MS = 10 * 60_000

const log = (event: string, data: Record<string, unknown>) =>
  console.log(JSON.stringify({ at: new Date().toISOString(), event, ...data }))

async function readBody(req: IncomingMessage): Promise<string> {
  let body = ''
  for await (const chunk of req) {
    body += chunk
    if (body.length > MAX_BODY_BYTES) throw new Error('body too large')
  }
  return body
}

const SPONSOR_RETRY_MS = 10_000

async function connectSponsor(): Promise<ReturnType<typeof sponsorService> & { feePayer: Address }> {
  const url = process.env.KORA_URL ?? ''
  const kora = koraClient(url, process.env.KORA_API_KEY ?? '')
  for (;;) {
    try {
      const open = await koraClient(url, '')('getPayerSigner', {}).then(
        () => true,
        (error: unknown) => {
          if (error instanceof Error && error.message.endsWith('HTTP 401')) return false
          throw error
        },
      )
      if (open) throw new Error('Kora answers without an API key; refusing to sponsor through it')
      const feePayer = address(String((await kora('getPayerSigner', {})).signer_address))
      const lamportsPerHour = Number(process.env.SPONSOR_LAMPORTS_PER_HOUR ?? 100_000_000)
      const service = sponsorService(kora, feePayer, log, lamportsPerHour)
      setInterval(service.prune, 60_000).unref()
      log('sponsor-ready', { feePayer, lamportsPerHour })
      return { ...service, feePayer }
    } catch (error) {
      log('sponsor-unavailable', { error: error instanceof Error ? error.message : String(error) })
      await new Promise((resolve) => setTimeout(resolve, SPONSOR_RETRY_MS))
    }
  }
}

let phoenixLast: { at: number; accounts: PhoenixAccounts } | undefined
let phoenixLoading: Promise<PhoenixAccounts> | undefined

function phoenix(): Promise<PhoenixAccounts> {
  if (phoenixLast && Date.now() - phoenixLast.at < PHOENIX_REFRESH_MS) return Promise.resolve(phoenixLast.accounts)
  phoenixLoading ??= loadPhoenixAccounts()
    .then((accounts) => {
      phoenixLast = { at: Date.now(), accounts }
      return accounts
    })
    .finally(() => (phoenixLoading = undefined))
  return phoenixLast ? phoenixLoading.catch(() => phoenixLast!.accounts) : phoenixLoading
}

const CROWD_REFRESH_MS = 10 * 60_000
const rpcUrl = process.env.RPC_URL
const clients = rpcUrl
  ? {
      rpc: createSolanaRpc(rpcUrl),
      rpcSubscriptions: createSolanaRpcSubscriptions(process.env.WS_URL ?? rpcUrl.replace(/^http/, 'ws')),
    }
  : undefined
const crowd = clients ? crowdTracker(clients) : undefined

async function followCrowd() {
  for (;;) {
    try {
      await crowd!.refresh()
      log('crowd-refreshed', { deposits: crowd!.deposits().length })
    } catch (error) {
      log('crowd-failed', { error: error instanceof Error ? error.message : String(error) })
    }
    await new Promise((resolve) => setTimeout(resolve, CROWD_REFRESH_MS))
  }
}

function startServer() {
  let sponsor: Awaited<ReturnType<typeof connectSponsor>> | undefined
  const sponsoring = Boolean(process.env.KORA_URL && process.env.KORA_API_KEY)
  if (sponsoring) void connectSponsor().then((ready) => (sponsor = ready))
  const origin = process.env.WEB_ORIGIN
  const cors: Record<string, string> = origin
    ? { 'access-control-allow-origin': origin, 'access-control-allow-headers': 'content-type' }
    : {}

  createServer(async (req, res) => {
    const json = (status: number, body: unknown) =>
      res.writeHead(status, { 'content-type': 'application/json', ...cors }).end(JSON.stringify(body))
    if (req.url === '/health') return json(200, { ok: true })
    if (req.url === '/crowd' && req.method === 'GET') {
      if (!crowd) return json(404, { error: 'not found' })
      return json(200, {
        windowMs: CROWD_WINDOW_MS,
        deposits: crowd.deposits().map(({ amount, at }) => [amount.toString(), at]),
      })
    }
    if (req.url === '/phoenix' && req.method === 'GET') {
      try {
        return json(200, await phoenix())
      } catch {
        return json(502, { error: 'phoenix snapshot unavailable' })
      }
    }
    if (req.url !== '/sponsor' || !sponsoring) return json(404, { error: 'not found' })
    if (req.method === 'OPTIONS') return res.writeHead(204, cors).end()
    if (!sponsor) return json(503, { error: 'sponsor starting' })
    if (req.method === 'GET') return json(200, { feePayer: sponsor.feePayer })
    if (req.method !== 'POST') return json(405, { error: 'method not allowed' })
    try {
      const { transaction } = JSON.parse(await readBody(req)) as { transaction?: unknown }
      if (typeof transaction !== 'string') return json(400, { error: 'send { transaction: base64 }' })
      const forwardedFor = req.headers['x-forwarded-for']
      const ip = clientIp(
        Array.isArray(forwardedFor) ? forwardedFor.join(',') : forwardedFor,
        req.socket.remoteAddress,
        process.env.TRUST_PROXY === '1',
      )
      const { status, body } = await sponsor.send(transaction, ip)
      return json(status, body)
    } catch {
      return json(400, { error: 'bad request' })
    }
  }).listen(port)
  log('server-started', { port, sponsor: sponsoring })
}

async function startLiquidator(clients: Clients, secret: string) {
  const intervalMs = Number(process.env.LIQUIDATOR_INTERVAL_MS ?? 5_000)
  const signer = await createKeyPairSignerFromBytes(new Uint8Array(JSON.parse(secret) as number[]))
  const keys = await poolKeys()
  const users = new Map<Address, UserAccount>()
  await watchUsers(clients, users, log)
  if (!users.has(await userAccount(signer.address))) {
    throw new Error(`liquidator ${signer.address} needs its own user account (pnpm user open)`)
  }
  const chain = rpcChain(clients, signer, keys)
  log('liquidator-started', { liquidator: signer.address, users: users.size })
  for (;;) {
    try {
      await tick(chain, { signer, keys, phoenix: await phoenix(), users, log })
    } catch (error) {
      log('tick-failed', { error: error instanceof Error ? error.message : String(error) })
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
}

startServer()

if (crowd) void followCrowd()
const secret = process.env.LIQUIDATOR_KEYPAIR
if (clients && secret) {
  startLiquidator(clients, secret).catch((error: unknown) => {
    log('liquidator-stopped', { error: error instanceof Error ? error.message : String(error) })
    process.exit(1)
  })
}
