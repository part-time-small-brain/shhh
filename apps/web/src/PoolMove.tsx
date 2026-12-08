import { ata, deposit, depositCredit, openUser, poolKeys, setupFee, USDC_MINT, withdraw } from '@shhh/sdk'
import type { Instruction, TransactionPartialSigner } from '@solana/kit'
import { useEffect, useState } from 'react'
import { amountProblem, typedAmount } from './AmountInput.tsx'
import { sponsorSigner } from './chain.ts'
import { parseAmount, usd, usdExact } from './format.ts'
import { depositRoom, type Pool } from './usePool.ts'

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
  const credit = depositCredit(amount, live.pool, accountRent(live))
  if (credit === 0n) return 'Too little to move into the pool.'
  if (live.pool.paused) return 'Deposits are paused.'
  const room = depositRoom(live)
  return credit > room ? `The pool has room for ${usd(room)} more from you.` : undefined
}

export const hasLanded = (landed: bigint, { live, busy }: Pick<Pool, 'live' | 'busy'>) => landed > 0n && !busy && live !== undefined && live.aliasUsdc >= landed

async function moveIn(alias: TransactionPartialSigner, { user, phoenix }: Live, amount: bigint): Promise<Instruction[]> {
  return [...(user ? [] : [await openUser(alias, await sponsorSigner())]), await deposit(alias, await poolKeys(), phoenix, amount)]
}

// moves only what a deposit just paid in: following the balance would pull back money taken out to withdraw
export function useAutoDeposit(alias: TransactionPartialSigner, pool: Pool) {
  const { landed, live, clearLanded, act } = pool
  const ready = hasLanded(landed, pool)
  useEffect(() => {
    if (!ready || !live) return
    clearLanded()
    if (!moveProblem(live, landed)) void act('Deposit', () => moveIn(alias, live, landed))
  }, [ready])
}

export function PoolIn({ alias, pool: { live, busy, act, clearLanded } }: { alias: TransactionPartialSigner; pool: Pool }) {
  if (!live || depositCredit(live.aliasUsdc, live.pool, accountRent(live)) === 0n) return null
  const { aliasUsdc } = live
  const problem = moveProblem(live, aliasUsdc)
  return (
    <>
      <button
        className="wide hot"
        disabled={busy || problem !== undefined}
        onClick={() => {
          clearLanded()
          void act('Deposit', () => moveIn(alias, live, aliasUsdc))
        }}
      >
        Move {usd(aliasUsdc)} into the pool
      </button>
      {problem && <p className="hint">{problem}</p>}
    </>
  )
}

export function PoolOut({ alias, pool: { live, health, waitsForMark, busy, act, clearLanded } }: { alias: TransactionPartialSigner; pool: Pool }) {
  const [amount, setAmount] = useState('')
  if (!live || !health || health.free === 0n) return null
  const { pool, phoenix } = live
  const { free } = health
  const usdc = parseAmount(amount, 6)
  const share = usdc ? deficitShare(usdc, pool) : 0n
  const problem =
    amount === ''
      ? undefined
      : (amountProblem(amount) ??
        (usdc! > free ? `You can take out ${usd(free)}.` : waitsForMark ? "Phoenix's price is out of date: withdrawals wait while you have open positions." : undefined))

  return (
    <div className="move">
      <h2>Take it out of the pool</h2>
      <label className="box">
        <span>USDC, up to {usd(free)}</span>
        <input inputMode="decimal" placeholder="0.00" value={amount} onChange={(event) => setAmount(typedAmount(event.target.value, amount))} />
      </label>
      <dl className="kv">
        <div>
          <dt>Pool withdrawal fee</dt>
          <dd>+{usdExact(pool.withdrawFee)}</dd>
        </div>
        {share > 0n && (
          <div>
            <dt>Share of the pool's loss</dt>
            <dd>+{usdExact(share)}</dd>
          </div>
        )}
        <div className="total">
          <dt>From your collateral</dt>
          <dd>{usd(usdc ? usdc + pool.withdrawFee + share : 0n)}</dd>
        </div>
      </dl>
      {problem && <p className="hint">{problem}</p>}
      {pool.insurance < 0n && <p className="warn">The pool is {usd(-pool.insurance)} short after a loss. Withdrawals pay a share of it, already counted above.</p>}
      <button
        className="wide"
        disabled={busy || !usdc || problem !== undefined}
        onClick={() => {
          clearLanded()
          void act('Withdraw', async () => [await withdraw(alias, await poolKeys(), phoenix, await ata(alias.address, USDC_MINT), usdc!)]).then(() => setAmount(''))
        }}
      >
        Take out {usd(usdc ?? 0n)}
      </button>
    </div>
  )
}
