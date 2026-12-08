import {
  closeAccount,
  closeInsurancePosition,
  decodePool,
  isAbandoned,
  liquidate,
  type PhoenixAccounts,
  type Pool,
  POOL_ERRORS,
  type PoolKeys,
  reconcile,
  type UserAccount,
} from '@shhh/sdk'
import type { Address, Instruction, TransactionSigner } from '@solana/kit'

export type Chain = {
  pool(): Promise<Uint8Array>
  slot(): Promise<bigint>
  simulate(instructions: Instruction[]): Promise<{ err: unknown; poolAfter: Uint8Array | null }>
  send(instructions: Instruction[]): Promise<string>
}

export type Context = {
  signer: TransactionSigner
  keys: PoolKeys
  phoenix: PhoenixAccounts
  users: Map<Address, UserAccount>
  log: (event: string, data: Record<string, unknown>) => void
}

const NOT_LIQUIDATABLE = 6003
const INVALID_ACCOUNT = 6008
const NO_RECEIVER = '11111111111111111111111111111111'
const CLOSE_USDC_ACCOUNT = 4
// one transaction matches at most 64 orders, so a large position takes several
const MAX_FILLS = 20

function customError(err: unknown): number | undefined {
  const failure = (err as { InstructionError?: [unknown, { Custom?: number | bigint }] } | null)?.InstructionError
  const code = failure?.[1]?.Custom
  return code === undefined ? undefined : Number(code)
}

function absorbs(before: Pool, after: Pool): boolean {
  const risk = (pool: Pool) =>
    JSON.stringify([
      pool.insurance,
      pool.paused,
      pool.markets.map((market) => [market.insurancePosition.baseLots, market.insurancePosition.virtualQuoteLots]),
    ], (_, value) => (typeof value === 'bigint' ? value.toString() : value))
  return risk(before) !== risk(after)
}

const describe = (err: unknown) => {
  const code = customError(err)
  return (
    (code !== undefined && POOL_ERRORS[code as keyof typeof POOL_ERRORS]) ||
    JSON.stringify(err, (_, value) => (typeof value === 'bigint' ? Number(value) : value))
  )
}

async function trySend(chain: Chain, context: Context, event: string, data: Record<string, unknown>, instructions: Instruction[]) {
  try {
    context.log(event, { ...data, signature: await chain.send(instructions) })
    return true
  } catch (error) {
    context.log(`${event}-failed`, { ...data, error: error instanceof Error ? error.message : String(error) })
    return false
  }
}

async function trySimulate(chain: Chain, context: Context, event: string, data: Record<string, unknown>, instructions: Instruction[]) {
  try {
    return await chain.simulate(instructions)
  } catch (error) {
    context.log(`${event}-unchecked`, { ...data, error: error instanceof Error ? error.message : String(error) })
    return undefined
  }
}

// sends until the program has nothing left to close
async function closeAll(chain: Chain, context: Context, event: string, data: Record<string, unknown>, instructions: Instruction[], done: (err: unknown) => boolean) {
  for (let fills = 0; fills < MAX_FILLS; fills++) {
    const simulated = await trySimulate(chain, context, event, data, instructions)
    if (!simulated) return 'unchecked'
    if (simulated.err !== null) {
      if (done(simulated.err)) return 'closed'
      context.log(`${event}-skipped`, { ...data, error: describe(simulated.err) })
      return 'stuck'
    }
    if (!(await trySend(chain, context, event, data, instructions))) return 'stuck'
  }
  return 'closed'
}

const notLiquidatable = (err: unknown) => customError(err) === NOT_LIQUIDATABLE
const nothingInsured = (err: unknown) => (err as { InstructionError?: [unknown, unknown] }).InstructionError?.[1] === 'InvalidArgument'
const abs = (value: bigint) => (value < 0n ? -value : value)

export async function tick(chain: Chain, context: Context): Promise<void> {
  const poolBytes = await chain.pool()
  const pool = decodePool(poolBytes)

  const sync = [reconcile(context.keys)]
  const results = { closed: 0, unchecked: 0, stuck: 0 }
  const synced = await chain.simulate(sync)
  if (synced.err !== null) {
    results.stuck++
    context.log('reconcile-failed', { error: describe(synced.err) })
  } else if (synced.poolAfter && absorbs(pool, decodePool(synced.poolAfter))) {
    if (!(await trySend(chain, context, 'reconcile', {}, sync))) results.stuck++
  }

  const largestFirst = [...context.users]
    .filter(([, user]) => user.owner !== context.signer.address)
    .flatMap(([account, user]) => user.positions.map((position) => ({ account, position, size: abs(position.virtualQuoteLots) })))
    .sort((a, b) => (a.size === b.size ? 0 : a.size < b.size ? 1 : -1))
  for (const { account, position } of largestFirst) {
    const market = pool.markets.find((candidate) => candidate.index === position.marketIndex)
    if (!market) continue
    const instructions = [
      await liquidate(context.signer, account, context.keys, context.phoenix, market.index, market.phoenixMarket),
    ]
    const data = { user: account, market: market.symbol }
    results[await closeAll(chain, context, 'liquidate', data, instructions, notLiquidatable)]++
  }

  for (const market of pool.markets) {
    if (market.insurancePosition.baseLots === 0n) continue
    const instructions = [await closeInsurancePosition(context.signer, context.keys, context.phoenix, market.index, market.phoenixMarket)]
    results[await closeAll(chain, context, 'close-insurance', { market: market.symbol }, instructions, nothingInsured)]++
  }

  // ends the pass as failed, so the heartbeat stops
  if (results.unchecked > 0) throw new Error(`${results.unchecked} positions could not be checked`)
  if (results.stuck > 0) throw new Error(`${results.stuck} liquidations or reconciles are failing`)

  if (pool.rentReceiver === NO_RECEIVER) return
  const slot = await chain.slot()
  for (const [account, user] of context.users) {
    if (user.owner === context.signer.address || !isAbandoned(user, slot)) continue
    const close = await closeAccount(context.signer, user.owner, pool.rentReceiver, context.keys)
    // an owner can hand its USDC account to another key, which fails the close
    const withoutUsdcAccount: Instruction = { ...close, accounts: (close.accounts ?? []).map((meta, i) => (i === CLOSE_USDC_ACCOUNT ? { ...meta, address: context.signer.address } : meta)) }
    for (const instruction of [close, withoutUsdcAccount]) {
      const simulated = await trySimulate(chain, context, 'close-abandoned', { user: account }, [instruction])
      if (!simulated) break
      const { err } = simulated
      if (err === null) {
        if (await trySend(chain, context, 'close-abandoned', { user: account }, [instruction])) context.users.delete(account)
        break
      }
      if (customError(err) !== INVALID_ACCOUNT) {
        context.log('close-abandoned-skipped', { user: account, error: describe(err) })
        break
      }
      if (instruction === withoutUsdcAccount) context.users.delete(account)
    }
  }
}
