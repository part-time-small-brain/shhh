import { CASH_MINT, cashSwapRefusal, cashSwapTransaction, type JupiterBuild, SWAP_FEE, sponsorFeeAccounts, swapFee, USDC_MINT, type WorldOrder, worldFee, worldOrderRefusal, type WorldRequest } from '@shhh/sdk'
import { type Address, address, generateKeyPairSigner, getTransactionEncoder } from '@solana/kit'
import { orderParams, swapParams } from './predictions.ts'
import { jupiterApi, type Upstream, worldApi } from './world.ts'

const ONE = 1_000_000n
const JUPITER_GAP_MS = 2_500
const CATEGORIES = ['crypto', 'sports']

type Market = { status: string; yesBid?: string | null; yesAsk?: string | null; accounts: Record<string, { yesMint: string; isInitialized: boolean } | undefined> }

const key = process.env.WORLD_API_KEY
if (!key) throw new Error('set WORLD_API_KEY')
const world = worldApi(key)
const alias = (await generateKeyPairSigner()).address
const sponsor = (await generateKeyPairSigner()).address
const { cash: feeAccount } = await sponsorFeeAccounts(sponsor)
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
  const reply = answered<WorldOrder>(await world.order(orderParams(request, sponsor, feeAccount)))
  const refusal = worldOrderRefusal(reply, request, sponsor, feeAccount)
  if (refusal) throw new Error(`World answered, but our sponsor would refuse it: ${refusal}`)
  if (worldFee(reply) <= 0n) throw new Error('World answered without our fee')
  return `${reply.inAmount} in, ${reply.outAmount} out, ${worldFee(reply)} fee`
}

let outcome: Address | undefined
for (const category of CATEGORIES) {
  await check(`${category} markets`, async () => {
    const { events } = answered<{ events: { markets?: Market[] }[] }>(await world.events({ category, status: 'active', withNestedMarkets: 'true', sortBy: 'volume24h', limit: '40' }))
    const open = events.flatMap((event) => event.markets ?? []).filter((market) => market.status === 'active' && market.yesBid && market.yesAsk && market.accounts[CASH_MINT]?.isInitialized)
    if (open[0]) outcome ??= address(open[0].accounts[CASH_MINT]!.yesMint)
    return `${events.length} events, ${open.length} open markets`
  })
}
await check('positions', async () => `${answered<{ positions: unknown[] }>(await world.positions(alias)).positions.length} for a new account`)
if (outcome) {
  const mint = outcome
  await check('market by mint', async () => answered<Market>(await world.market(mint)).status)
  await check('buy order', () => order({ alias, inputMint: CASH_MINT, outputMint: mint, amount: ONE }))
  await check('sell order', () => order({ alias, inputMint: mint, outputMint: CASH_MINT, amount: ONE }))
}
for (const [name, inputMint] of [['USDC to CASH', USDC_MINT], ['CASH to USDC', CASH_MINT]] as const) {
  await check(name, async () => {
    const swapped = inputMint === USDC_MINT ? ONE - SWAP_FEE : ONE
    const build = answered<JupiterBuild>(await jupiterApi(process.env.JUPITER_API_KEY).build(swapParams(alias, inputMint, swapped, sponsor)))
    const wire = new Uint8Array(getTransactionEncoder().encode(cashSwapTransaction(build, sponsor, await swapFee(alias, sponsor))))
    const refusal = await cashSwapRefusal(wire, sponsor, { alias, inputMint, amount: ONE })
    if (refusal) throw new Error(`Jupiter answered, but our sponsor would refuse it: ${refusal}`)
    return `${build.inAmount} in, ${build.outAmount} out`
  })
  await new Promise((resolve) => setTimeout(resolve, JUPITER_GAP_MS))
}
process.exitCode = failed || !outcome ? 1 : 0
