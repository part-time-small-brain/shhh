import { deposit, depositCredit, openUser, poolKeys, setupFee } from '@shhh/sdk'
import type { Instruction, TransactionPartialSigner } from '@solana/kit'
import { useEffect } from 'react'
import { MAYBE_SENT, sponsorSigner } from './chain.ts'
import { errorText, usd } from './format.ts'
import { depositRoom, type Pool } from './usePool.ts'

const ARRIVAL_TRIES = 20
const ARRIVAL_RETRY_MS = 3_000

type Live = NonNullable<Pool['live']>

export function deficitShare(amount: bigint, { insurance, totalCollateral }: { insurance: bigint; totalCollateral: bigint }): bigint {
  const backed = totalCollateral + insurance
  if (insurance >= 0n || backed <= 0n) return 0n
  return (amount * totalCollateral + backed - 1n) / backed - amount
}

export function accountRent({ pool, user, markets, usdcLockedToPool, lamportsPerByte }: Live): bigint {
  const market = pool.markets.find(({ symbol }) => symbol === 'SOL')
  const sol = market && markets.get(market.index)
  return sol ? setupFee(pool, user ?? null, sol, usdcLockedToPool, lamportsPerByte) : 0n
}

export function moveProblem(live: Live, amount: bigint): string | undefined {
  if (live.pool.paused) return 'Deposits are paused.'
  if (depositRoom(live) === 0n) return 'The pool has no room for more from you.'
  return depositCredit(amount, live.pool, accountRent(live)) === 0n ? 'Too little to move into the pool.' : undefined
}

export function cannotMoveIn({ live }: Pick<Pool, 'live'>): boolean {
  return live !== undefined && depositCredit(live.aliasUsdc, live.pool, accountRent(live)) > 0n && (live.pool.paused || depositRoom(live) === 0n)
}

export function fitting(live: Live, amount: bigint): bigint {
  const most = depositRoom(live) + live.pool.depositFee + accountRent(live)
  return amount < most ? amount : most
}

export const hasLanded = (landed: bigint, { live, busy, held }: Pick<Pool, 'live' | 'busy' | 'held'>) => landed > 0n && !busy && !held && live !== undefined && live.aliasUsdc >= landed

async function moveIn(alias: TransactionPartialSigner, live: Live, amount: bigint): Promise<Instruction[]> {
  const problem = moveProblem(live, amount)
  if (problem) throw new Error(problem)
  const { user, phoenix } = live
  return [...(user ? [] : [await openUser(alias, await sponsorSigner())]), await deposit(alias, await poolKeys(), phoenix, amount)]
}

// moves only what a deposit just paid in: following the balance would pull back money taken out to withdraw
export function useAutoDeposit(alias: TransactionPartialSigner, pool: Pool) {
  const { landed, live, clearLanded, act } = pool
  const ready = hasLanded(landed, pool)
  useEffect(() => {
    if (!ready || !live) return
    clearLanded()
    void act('Deposit', () => moveIn(alias, live, fitting(live, landed)))
  }, [ready])
}

export function PoolIn({ alias, pool: { live, busy, held, act, clearLanded } }: { alias: TransactionPartialSigner; pool: Pool }) {
  if (!live || depositCredit(live.aliasUsdc, live.pool, accountRent(live)) === 0n) return null
  const amount = fitting(live, live.aliasUsdc)
  const problem = moveProblem(live, amount)
  return (
    <div className="move-in">
      <button
        className="wide hot"
        disabled={busy || held || problem !== undefined}
        onClick={() => {
          clearLanded()
          void act('Deposit', () => moveIn(alias, live, amount)).then(clearLanded)
        }}
      >
        Move {usd(problem ? live.aliasUsdc : amount)} into the pool
      </button>
      {problem && <p className="hint">{problem}</p>}
    </div>
  )
}

export function poolCost(amount: bigint, pool: Parameters<typeof deficitShare>[1] & { withdrawFee: bigint }): bigint {
  return amount > 0n ? pool.withdrawFee + deficitShare(amount, pool) : 0n
}

export async function coverFromPool(deposit: bigint, held: () => Promise<bigint>, takeOut: (amount: bigint) => Promise<unknown>): Promise<void> {
  const before = await held()
  if (before >= deposit) return
  let unsure: unknown
  await takeOut(deposit - before).catch((error: unknown) => {
    if (!errorText(error).includes(MAYBE_SENT)) throw error
    unsure = error
  })
  for (let tries = 0; tries < ARRIVAL_TRIES; tries++) {
    if ((await held()) >= deposit) return
    await new Promise((resolve) => setTimeout(resolve, ARRIVAL_RETRY_MS))
  }
  throw unsure ?? new Error('your money left the pool but is slow to show in your private account. Try again in a moment')
}
