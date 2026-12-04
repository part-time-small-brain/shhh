import {
  decodePool,
  liquidate,
  type PhoenixAccounts,
  type Pool,
  POOL_ERRORS,
  type PoolKeys,
  reconcile,
  type UserAccount,
} from '@nameless/sdk'
import type { Address, Instruction, TransactionSigner } from '@solana/kit'

export type Chain = {
  pool(): Promise<Uint8Array>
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
  } catch (error) {
    context.log(`${event}-failed`, { ...data, error: error instanceof Error ? error.message : String(error) })
  }
}

export async function tick(chain: Chain, context: Context): Promise<void> {
  const poolBytes = await chain.pool()
  const pool = decodePool(poolBytes)

  const sync = [reconcile(context.keys)]
  const synced = await chain.simulate(sync)
  if (synced.err !== null) {
    context.log('reconcile-failed', { error: describe(synced.err) })
  } else if (synced.poolAfter && absorbs(pool, decodePool(synced.poolAfter))) {
    await trySend(chain, context, 'reconcile', {}, sync)
  }

  for (const [account, user] of context.users) {
    if (user.owner === context.signer.address) continue
    for (const position of user.positions) {
      const market = pool.markets.find((candidate) => candidate.index === position.marketIndex)
      if (!market) continue
      const instructions = [
        await liquidate(context.signer, account, context.keys, context.phoenix, market.index, market.phoenixMarket),
      ]
      const { err } = await chain.simulate(instructions)
      const data = { user: account, market: market.symbol }
      if (err === null) {
        await trySend(chain, context, 'liquidate', data, instructions)
      } else if (customError(err) !== NOT_LIQUIDATABLE) {
        context.log('liquidate-skipped', { ...data, error: describe(err) })
      }
    }
  }
}
