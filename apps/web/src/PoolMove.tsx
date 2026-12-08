import { ata, deposit, depositCredit, openUser, poolKeys, setupFee, USDC_MINT, withdraw } from '@shhh/sdk'
import type { Instruction, TransactionPartialSigner } from '@solana/kit'
import { useEffect, useState } from 'react'
import { amountProblem, typedAmount } from './AmountInput.tsx'
import { sponsorSigner } from './chain.ts'
import { dollarsText, parseAmount, usd, usdExact } from './format.ts'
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
  if (live.pool.paused) return 'Deposits are paused.'
  if (depositRoom(live) === 0n) return 'The pool has no room for more from you.'
  return depositCredit(amount, live.pool, accountRent(live)) === 0n ? 'Too little to move into the pool.' : undefined
}

export function fitting(live: Live, amount: bigint): bigint {
  const most = depositRoom(live) + live.pool.depositFee + accountRent(live)
  return amount < most ? amount : most
}

export const hasLanded = (landed: bigint, { live, busy }: Pick<Pool, 'live' | 'busy'>) => landed > 0n && !busy && live !== undefined && live.aliasUsdc >= landed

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

export function PoolIn({ alias, pool: { live, busy, act, clearLanded } }: { alias: TransactionPartialSigner; pool: Pool }) {
  if (!live || depositCredit(live.aliasUsdc, live.pool, accountRent(live)) === 0n) return null
  const amount = fitting(live, live.aliasUsdc)
  const problem = moveProblem(live, amount)
  return (
    <div className="move-in">
      <button
        className="wide hot"
        disabled={busy || problem !== undefined}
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
      <label className="box" htmlFor="take-out">
        <span className="box-head">
          USDC to take out
          <span>
            {usd(free)}{' '}
            <button type="button" className="link" onClick={() => setAmount(dollarsText(free))}>
              Max
            </button>
          </span>
        </span>
        <input id="take-out" inputMode="decimal" placeholder="0.00" value={amount} onChange={(event) => setAmount(typedAmount(event.target.value, amount))} />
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
