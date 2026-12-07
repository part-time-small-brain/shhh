import { CASH_MINT, cashOutRefusal, cashOutTransaction, type JupiterBuild, USDC_MINT, type WorldOrder, worldOrderRefusal, type WorldRequest } from '@shhh/sdk'
import { type Address, address, generateKeyPairSigner, getTransactionEncoder } from '@solana/kit'
import { cashOutParams, orderParams } from './predictions.ts'
import { jupiterApi, type Upstream, worldApi } from './world.ts'

const ONE = 1_000_000n
const CATEGORIES = ['crypto', 'sports']

type Market = { status: string; accounts: Record<string, { yesMint: string; isInitialized: boolean } | undefined> }

const key = process.env.WORLD_API_KEY
if (!key) throw new Error('set WORLD_API_KEY')
const world = worldApi(key)
const alias = (await generateKeyPairSigner()).address
const sponsor = (await generateKeyPairSigner()).address
let failed = false

async function check(name: string, run: () => Promise<string>) {
  try {
    console.log(`ok    ${name}: ${await run()}`)
  } catch (error) {
    failed = true
    console.log(`FAIL  ${name}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function answered<T>({ status, body }: Upstream): T {
  if (status !== 200) throw new Error(`HTTP ${status} ${JSON.stringify(body).slice(0, 300)}`)
  return body as T
}

async function order(request: WorldRequest) {
  const reply = answered<WorldOrder>(await world.order(orderParams(request, sponsor)))
  const refusal = worldOrderRefusal(reply, request, sponsor)
  if (refusal) throw new Error(`World answered, but our sponsor would refuse it: ${refusal}`)
  return `${reply.inAmount} in, ${reply.outAmount} out`
}

let outcome: Address | undefined
for (const category of CATEGORIES) {
  await check(`${category} markets`, async () => {
    const { events } = answered<{ events: { markets?: Market[] }[] }>(await world.events({ category, status: 'active', withNestedMarkets: 'true', sortBy: 'volume24h', limit: '40' }))
    const open = events.flatMap((event) => event.markets ?? []).filter((market) => market.status === 'active' && market.accounts[CASH_MINT]?.isInitialized)
    if (open[0]) outcome ??= address(open[0].accounts[CASH_MINT]!.yesMint)
    return `${events.length} events, ${open.length} open markets`
  })
}
await check('positions', async () => `${answered<{ positions: unknown[] }>(await world.positions(alias)).positions.length} for a new account`)
if (outcome) {
  const mint = outcome
  await check('market by mint', async () => answered<Market>(await world.market(mint)).status)
  await check('buy order', () => order({ alias, inputMint: USDC_MINT, outputMint: mint, amount: ONE }))
  await check('sell order', () => order({ alias, inputMint: mint, outputMint: USDC_MINT, amount: ONE }))
}
await check('cash-out', async () => {
  const build = answered<JupiterBuild>(await jupiterApi(process.env.JUPITER_API_KEY).build(cashOutParams(alias, ONE, sponsor)))
  const refusal = await cashOutRefusal(new Uint8Array(getTransactionEncoder().encode(cashOutTransaction(build, sponsor))), sponsor, alias, ONE)
  if (refusal) throw new Error(`Jupiter answered, but our sponsor would refuse it: ${refusal}`)
  return `${build.inAmount} CASH in, ${build.outAmount} USDC out`
})
process.exitCode = failed || !outcome ? 1 : 0
