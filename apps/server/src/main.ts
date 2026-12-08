import { createServer } from 'node:http'
import { loadPhoenixAccounts, type PhoenixAccounts, poolKeys, type UserAccount, userAccount } from '@shhh/sdk'
import { type Address, address, createKeyPairSignerFromBytes, createSolanaRpc, createSolanaRpcSubscriptions } from '@solana/kit'
import { candleReader } from './candles.ts'
import { type Clients, rpcChain, watchUsers } from './chain.ts'
import { CROWD_VAULTS, crowdTracker } from './crowd.ts'
import { type Heartbeat, heartbeat } from './heartbeat.ts'
import { handler, predicting, sponsoring } from './http.ts'
import { tick } from './liquidator.ts'
import { monitor } from './monitor.ts'
import { predictionsService } from './predictions.ts'
import { checkBalance, type Kora, koraClient, lowBalanceLamports, sponsorService } from './sponsor.ts'
import { tvlReader } from './tvl.ts'
import { jupiterApi, worldApi } from './world.ts'

const port = Number(process.env.PORT ?? 8787)
const PHOENIX_REFRESH_MS = 10 * 60_000

const log = (event: string, data: Record<string, unknown>) =>
  console.log(JSON.stringify({ at: new Date().toISOString(), event, ...data }))

const SPONSOR_RETRY_MS = 10_000
const KORA_CHECK_MS = 60_000
const SILENT_MS = 3 * 60_000
const health: Heartbeat[] = []

function watched(name: string): Heartbeat {
  const part = heartbeat(name, SILENT_MS)
  health.push(part)
  return part
}
const LOW_BALANCE_LAMPORTS = lowBalanceLamports(process.env.SPONSOR_LOW_BALANCE_LAMPORTS)
const BALANCE_CHECK_MS = 5 * 60_000

async function connectKora(url: string, name: string): Promise<{ kora: Kora; feePayer: Address }> {
  const kora = koraClient(url, process.env.KORA_API_KEY ?? '')
  const part = watched(`kora ${name}`)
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
      if (process.env.RPC_URL) {
        const rpc = createSolanaRpc(process.env.RPC_URL)
        const check = () =>
          checkBalance(async () => (await rpc.getBalance(feePayer).send()).value, LOW_BALANCE_LAMPORTS, (event, data) => log(event, { sponsor: name, ...data }))
        void check()
        setInterval(check, BALANCE_CHECK_MS).unref()
      }
      log('sponsor-ready', { sponsor: name, feePayer })
      part.beat()
      setInterval(() => kora('getPayerSigner', {}).then(part.beat, () => {}), KORA_CHECK_MS).unref()
      return { kora, feePayer }
    } catch (error) {
      log('sponsor-unavailable', { sponsor: name, error: error instanceof Error ? error.message : String(error) })
      await new Promise((resolve) => setTimeout(resolve, SPONSOR_RETRY_MS))
    }
  }
}

async function connectSponsor() {
  const { kora, feePayer } = await connectKora(process.env.KORA_URL ?? '', 'pool')
  const service = sponsorService(kora, feePayer, log)
  setInterval(service.prune, 60_000).unref()
  return { ...service, feePayer }
}

async function connectPredictions() {
  const { kora, feePayer } = await connectKora(process.env.KORA_WORLD_URL ?? '', 'predictions')
  const rpc = createSolanaRpc(process.env.RPC_URL ?? '')
  const account = async (address: Address) => {
    const { value } = await rpc.getAccountInfo(address, { encoding: 'base64', commitment: 'confirmed' }).send()
    return value ? new Uint8Array(Buffer.from(value.data[0], 'base64')) : null
  }
  const world = worldApi(process.env.WORLD_API_KEY ?? '', fetch, log)
  const service = predictionsService({ world, jupiter: jupiterApi(process.env.JUPITER_API_KEY, fetch, log), kora, sponsor: feePayer, account, log })
  setInterval(service.prune, 60_000).unref()
  return { ...service, feePayer }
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
const crowds = clients && process.env.WEB_ORIGIN
  ? Object.fromEntries(Object.entries(CROWD_VAULTS).map(([rail, vault]) => [rail, crowdTracker(clients, vault)]))
  : undefined

async function followCrowd(rail: string, crowd: ReturnType<typeof crowdTracker>) {
  for (;;) {
    try {
      await crowd.refresh()
      log('crowd-refreshed', { rail, deposits: crowd.deposits()?.length })
    } catch (error) {
      log('crowd-failed', { rail, error: error instanceof Error ? error.message : String(error) })
    }
    await new Promise((resolve) => setTimeout(resolve, CROWD_REFRESH_MS))
  }
}

function startServer() {
  let sponsor: Awaited<ReturnType<typeof connectSponsor>> | undefined
  let predictions: Awaited<ReturnType<typeof connectPredictions>> | undefined
  const env = process.env
  createServer(handler(env, { sponsor: () => sponsor, crowds, phoenix, candles: candleReader(), tvl: tvlReader(), health, predictions: () => predictions })).listen(port)
  if (sponsoring(env)) void connectSponsor().then((ready) => (sponsor = ready))
  if (predicting(env)) void connectPredictions().then((ready) => (predictions = ready))
  log('server-started', { port, sponsor: sponsoring(env), predictions: predicting(env), geofence: env.COUNTRY_HEADER ?? 'off' })
}

async function startLiquidator(clients: Clients, secret: string) {
  const intervalMs = Number(process.env.LIQUIDATOR_INTERVAL_MS ?? 5_000)
  const part = watched('liquidator')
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
      part.beat()
    } catch (error) {
      log('tick-failed', { error: error instanceof Error ? error.message : String(error) })
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
}

const LIQUIDATOR_LOW_LAMPORTS = 50_000_000n
const MONITOR_TICK_MS = 60_000
const MONITOR_RPC_TIMEOUT_MS = 5_000
const rpcTimeout = () => ({ abortSignal: AbortSignal.timeout(MONITOR_RPC_TIMEOUT_MS) })

async function startMonitor({ rpc }: Clients) {
  const { pool } = await poolKeys()
  const env = process.env
  const roles = [
    ['Pool sponsor', env.SPONSOR_ADDRESS, LOW_BALANCE_LAMPORTS],
    ['Predictions sponsor', env.PREDICTIONS_SPONSOR_ADDRESS, LOW_BALANCE_LAMPORTS],
    ['Liquidator', env.LIQUIDATOR_ADDRESS, LIQUIDATOR_LOW_LAMPORTS],
  ] as const
  const watched = roles.flatMap(([role, account, lowLamports]) => (account ? [{ role, account: address(account), lowLamports }] : []))
  const reads = {
    balance: async (account: Address) => (await rpc.getBalance(account).send(rpcTimeout())).value,
    pool: async () => {
      const { value } = await rpc.getAccountInfo(pool, { encoding: 'base64' }).send(rpcTimeout())
      if (!value) throw new Error('pool not initialized')
      return new Uint8Array(Buffer.from(value.data[0], 'base64'))
    },
  }
  const healthUrls = [{ name: 'API', url: env.HEALTH_URL }, { name: 'Liquidator', url: env.LIQUIDATOR_HEALTH_URL }].flatMap(({ name, url }) => (url ? [{ name, url }] : []))
  const check = monitor(reads, { webhookUrl: env.ALERT_WEBHOOK_URL, health: healthUrls, stateFile: env.MONITOR_STATE_FILE, watched }, log)
  log('monitor-started', { watched: watched.map(({ role }) => role), health: healthUrls.map(({ name }) => name), webhook: Boolean(env.ALERT_WEBHOOK_URL) })
  for (;;) {
    await check()
    await new Promise((resolve) => setTimeout(resolve, MONITOR_TICK_MS))
  }
}

if (process.argv[2] === 'monitor') {
  if (!clients) throw new Error('the monitor needs RPC_URL')
  startMonitor(clients).catch((error: unknown) => {
    log('monitor-stopped', { error: error instanceof Error ? error.message : String(error) })
    process.exit(1)
  })
} else {
  startServer()
  for (const [rail, crowd] of Object.entries(crowds ?? {})) void followCrowd(rail, crowd)
  const secret = process.env.LIQUIDATOR_KEYPAIR
  if (clients && secret) {
    startLiquidator(clients, secret).catch((error: unknown) => {
      log('liquidator-stopped', { error: error instanceof Error ? error.message : String(error) })
      process.exit(1)
    })
  }
}
