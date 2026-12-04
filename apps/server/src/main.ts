import { createServer } from 'node:http'
import { loadPhoenixAccounts, poolKeys, type UserAccount, userAccount } from '@nameless/sdk'
import { type Address, createKeyPairSignerFromBytes, createSolanaRpc, createSolanaRpcSubscriptions } from '@solana/kit'
import { rpcChain, watchUsers } from './chain.ts'
import { tick } from './liquidator.ts'

const port = Number(process.env.PORT ?? 8787)
const PHOENIX_REFRESH_MS = 10 * 60_000

createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}')
    return
  }
  res.writeHead(404).end()
}).listen(port)

const log = (event: string, data: Record<string, unknown>) =>
  console.log(JSON.stringify({ at: new Date().toISOString(), event, ...data }))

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

const rpcUrl = process.env.RPC_URL
const secret = process.env.LIQUIDATOR_KEYPAIR
if (rpcUrl && secret) {
  startLiquidator(rpcUrl, secret).catch((error: unknown) => {
    log('liquidator-stopped', { error: error instanceof Error ? error.message : String(error) })
    process.exit(1)
  })
}
