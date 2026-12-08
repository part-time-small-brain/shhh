import { ata, deposit, depositCredit, NO_CAP, openUser, poolKeys, setupFee, USDC_MINT, withdraw } from '@shhh/sdk'
import type { TransactionPartialSigner } from '@solana/kit'
import { useState } from 'react'
import { amountProblem, typedAmount } from './AmountInput.tsx'
import { sponsorSigner } from './chain.ts'
import { dollarsText, parseAmount, usd, usdExact } from './format.ts'
import { depositRoom, type Pool } from './usePool.ts'

type Way = 'in' | 'out'

export const capNote = (userCap: bigint) => (userCap < NO_CAP ? `Max ${usd(userCap)} per account. ` : '')

export function deficitShare(amount: bigint, { insurance, totalCollateral }: { insurance: bigint; totalCollateral: bigint }): bigint {
  const backed = totalCollateral + insurance
  if (insurance >= 0n || backed <= 0n) return 0n
  return (amount * totalCollateral + backed - 1n) / backed - amount
}

export function depositMax(held: bigint, room: bigint, fees: bigint): bigint {
  if (room === 0n) return 0n
  return held < room + fees ? held : room + fees
}

export function PoolMove({ alias, pool: { live, health, waitsForMark, busy, status, act } }: { alias: TransactionPartialSigner; pool: Pool }) {
  const [way, setWay] = useState<Way>('in')
  const [amount, setAmount] = useState('')
  if (!live) return null
  const { pool, user, markets, aliasUsdc, usdcLockedToPool, lamportsPerByte, phoenix } = live
  const usdc = parseAmount(amount, 6)
  const solMarket = pool.markets.find((market) => market.symbol === 'SOL')
  const sol = solMarket && markets.get(solMarket.index)
  const setup = sol ? setupFee(pool, user ?? null, sol, usdcLockedToPool, lamportsPerByte) : 0n
  const credit = usdc ? depositCredit(usdc, pool, setup) : 0n
  const room = depositRoom(live)
  const share = usdc ? deficitShare(usdc, pool) : 0n
  const free = health?.free ?? 0n
  const max = way === 'in' ? depositMax(aliasUsdc, room, pool.depositFee + setup) : free
  const keys = poolKeys()

  const problem =
    amount === ''
      ? undefined
      : (amountProblem(amount) ??
        (way === 'in'
          ? usdc! > aliasUsdc
            ? `Your private account holds ${usd(aliasUsdc)}.`
            : credit === 0n
              ? 'A deposit has to be more than its fees.'
              : credit > room
                ? `The pool has room for ${usd(room)} more from you.`
                : pool.paused
                  ? 'Deposits are paused. Withdrawals still work.'
                  : undefined
          : usdc! > free
            ? `You can take out ${usd(free)}.`
            : waitsForMark
              ? "Phoenix's price is out of date: withdrawals wait while you have open positions."
              : undefined))

  return (
    <div className="move">
      <div className="seg" role="group" aria-label="Direction">
        {(['in', 'out'] as const).map((option) => (
          <button key={option} aria-pressed={way === option} onClick={() => setWay(option)}>
            {option === 'in' ? 'Into the pool' : 'Back to your private account'}
          </button>
        ))}
      </div>
      <dl className="kv">
        <div>
          <dt>In your private account</dt>
          <dd>{usd(aliasUsdc)}</dd>
        </div>
        <div>
          <dt>Withdrawable</dt>
          <dd>{health ? usd(free) : usd(0n)}</dd>
        </div>
      </dl>
      <label className="box">
        <span className="box-head">
          USDC
          <button type="button" className="link" disabled={max === 0n} onClick={() => setAmount(dollarsText(max))}>
            Max
          </button>
        </span>
        <input inputMode="decimal" placeholder="0.00" value={amount} onChange={(event) => setAmount(typedAmount(event.target.value, amount))} />
      </label>
      {way === 'in' ? (
        <dl className="kv">
          <div>
            <dt>You move</dt>
            <dd>{usd(usdc ?? 0n)}</dd>
          </div>
          <div>
            <dt>Pool deposit fee</dt>
            <dd>−{usdExact(pool.depositFee)}</dd>
          </div>
          {setup > 0n && (
            <div>
              <dt>Account rent</dt>
              <dd>−{usdExact(setup)}</dd>
            </div>
          )}
          <div className="total">
            <dt>Collateral you get</dt>
            <dd>{usd(credit)}</dd>
          </div>
        </dl>
      ) : (
        <dl className="kv">
          <div>
            <dt>You receive</dt>
            <dd>{usd(usdc ?? 0n)}</dd>
          </div>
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
            <dd>{usd((usdc ?? 0n) + pool.withdrawFee + share)}</dd>
          </div>
        </dl>
      )}
      {problem && <p className="hint">{problem}</p>}
      {pool.insurance < 0n && (
        <p className="warn">
          The pool is {usd(-pool.insurance)} short after a loss. Withdrawals and added margin pay a share of it, already counted in Withdrawable.
        </p>
      )}
      {way === 'in' ? (
        <button
          className="wide hot"
          disabled={busy || !usdc || problem !== undefined}
          onClick={() => act('Deposit', async () => [...(user ? [] : [await openUser(alias, await sponsorSigner())]), await deposit(alias, await keys, phoenix, usdc!)])}
        >
          Move {usd(usdc ?? 0n)} into the pool
        </button>
      ) : (
        <button
          className="wide"
          disabled={busy || !usdc || !health || problem !== undefined}
          onClick={() => act('Withdraw', async () => [await withdraw(alias, await keys, phoenix, await ata(alias.address, USDC_MINT), usdc!)])}
        >
          Move {usd(usdc ?? 0n)} to your private account
        </button>
      )}
      <p className="hint">{capNote(pool.userCap)}Network fees included.</p>
      {status && <p className="status">{status}</p>}
    </div>
  )
}
