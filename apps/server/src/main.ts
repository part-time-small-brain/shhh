import { createServer, type IncomingMessage } from 'node:http'
import { loadPhoenixAccounts, poolKeys, type UserAccount, userAccount } from '@nameless/sdk'
import { type Address, address, createKeyPairSignerFromBytes, createSolanaRpc, createSolanaRpcSubscriptions } from '@solana/kit'
import { rpcChain, watchUsers } from './chain.ts'
import { tick } from './liquidator.ts'
import { koraClient, sponsorService } from './sponsor.ts'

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

const clientIp = (req: IncomingMessage) =>
  (process.env.TRUST_PROXY === '1' ? String(req.headers['x-forwarded-for'] ?? '').split(',')[0]?.trim() : undefined) ||
  req.socket.remoteAddress ||
  'unknown'

async function startServer() {
  const koraUrl = process.env.KORA_URL
  const koraKey = process.env.KORA_API_KEY
  const kora = koraUrl && koraKey ? koraClient(koraUrl, koraKey) : undefined
  const feePayer = kora ? address(String((await kora('getPayerSigner', {})).signer_address)) : undefined
  const sponsor = kora && feePayer ? sponsorService(kora, feePayer) : undefined
  const cors = { 'access-control-allow-origin': process.env.WEB_ORIGIN ?? '', 'access-control-allow-headers': 'content-type' }

  createServer(async (req, res) => {
    const json = (status: number, body: unknown) =>
      res.writeHead(status, { 'content-type': 'application/json', ...cors }).end(JSON.stringify(body))
    if (req.url === '/health') return json(200, { ok: true })
    if (req.url !== '/sponsor' || !sponsor) return json(404, { error: 'not found' })
    if (req.method === 'OPTIONS') return res.writeHead(204, cors).end()
    if (req.method === 'GET') return json(200, { feePayer })
    if (req.method !== 'POST') return json(405, { error: 'method not allowed' })
    try {
      const { transaction } = JSON.parse(await readBody(req)) as { transaction?: unknown }
      if (typeof transaction !== 'string') return json(400, { error: 'send { transaction: base64 }' })
      const { status, body } = await sponsor(transaction, clientIp(req))
      return json(status, body)
    } catch {
      return json(400, { error: 'bad request' })
    }
  }).listen(port)
  log('server-started', { port, sponsor: feePayer ?? 'disabled' })
}

async function startLiquidator(rpcUrl: string, secret: string) {
  const clients = {
    rpc: createSolanaRpc(rpcUrl),
    rpcSubscriptions: createSolanaRpcSubscriptions(process.env.WS_URL ?? rpcUrl.replace(/^http/, 'ws')),
  }
  const intervalMs = Number(process.env.LIQUIDATOR_INTERVAL_MS ?? 5_000)
  const signer = await createKeyPairSignerFromBytes(new Uint8Array(JSON.parse(secret) as number[]))
  const keys = await poolKeys()
  const users = new Map<Address, UserAccount>()
  await watchUsers(clients, users, log)
  if (!users.has(await userAccount(signer.address))) {
    throw new Error(`liquidator ${signer.address} needs its own user account (pnpm user open)`)
  }
  const chain = rpcChain(clients, signer, keys)
  let phoenix = await loadPhoenixAccounts()
  let phoenixLoadedAt = Date.now()
  log('liquidator-started', { liquidator: signer.address, users: users.size })
  for (;;) {
    if (Date.now() - phoenixLoadedAt > PHOENIX_REFRESH_MS) {
      phoenixLoadedAt = Date.now()
      try {
        phoenix = await loadPhoenixAccounts()
      } catch (error) {
        log('phoenix-refresh-failed', { error: error instanceof Error ? error.message : String(error) })
      }
    }
    try {
      await tick(chain, { signer, keys, phoenix, users, log })
    } catch (error) {
      log('tick-failed', { error: error instanceof Error ? error.message : String(error) })
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
}

startServer().catch((error: unknown) => {
  log('server-stopped', { error: error instanceof Error ? error.message : String(error) })
  process.exit(1)
})

const rpcUrl = process.env.RPC_URL
const secret = process.env.LIQUIDATOR_KEYPAIR
if (rpcUrl && secret) {
  startLiquidator(rpcUrl, secret).catch((error: unknown) => {
    log('liquidator-stopped', { error: error instanceof Error ? error.message : String(error) })
    process.exit(1)
  })
}
