import { poolKeys, withdraw } from '@shhh/sdk'
import { type Address, address, type Instruction, isAddress } from '@solana/kit'
import { useState } from 'react'
import { amountProblem, typedAmount } from './AmountInput.tsx'
import type { Account } from './accounts.ts'
import { aliasRpc, assertFreshExit, exitUsdcAccount } from './chain.ts'
import { SHARED_RPC_REASON } from './config.ts'
import { dollarsText, parseAmount, usd, usdExact } from './format.ts'
import { destinationPayers } from './owner.ts'
import { answerWithin } from './plans.ts'
import { PoolIn, poolCost } from './PoolMove.tsx'
import type { Pool } from './usePool.ts'
import type { MainWallet } from './wallet.ts'

const LOOKUP_WAIT_MS = 10_000

type Props = {
  main: MainWallet
  funder: Address | undefined
  account: Account
  pool: Pool
}

export function DirectExit({ main, funder, account: { signer: alias, other }, pool }: Props) {
  const { live, health, waitsForMark, blocked, busy, act } = pool
  const [destination, setDestination] = useState('')
  const [amount, setAmount] = useState('')
  const usdc = parseAmount(amount, 6)
  const free = health?.free ?? 0n
  if (!live) return <p className="hint">{blocked ? "Trading isn't available where you are." : 'Loading…'}</p>
  if (free === 0n) {
    return (
      <div className="move">
        <PoolIn alias={alias} pool={pool} />
        <p>{live.user?.positions.length ? 'Close your positions to withdraw.' : 'Nothing in the pool to withdraw yet.'}</p>
      </div>
    )
  }
  const problem =
    amount === ''
      ? undefined
      : (amountProblem(amount) ??
        (usdc! > free ? `You can withdraw ${usd(free)}.` : waitsForMark ? "Phoenix's price is out of date: withdrawals wait while you have open positions." : undefined))

  async function exit(): Promise<Instruction[]> {
    const wallet = address(destination.trim())
    await assertFreshExit(wallet, main, funder, alias.address, other, () => answerWithin(destinationPayers(aliasRpc, wallet), LOOKUP_WAIT_MS, "your private account's RPC"))
    return [await withdraw(alias, await poolKeys(), live!.phoenix, await exitUsdcAccount(wallet), usdc!)]
  }

  return (
    <div className="move">
      <PoolIn alias={alias} pool={pool} />
      <label className="box" htmlFor="direct-wallet">
        <span>Fresh wallet</span>
        <input id="direct-wallet" autoComplete="off" spellCheck={false} placeholder="Address with a USDC account" value={destination} onChange={(event) => setDestination(event.target.value)} />
      </label>
      <label className="box" htmlFor="direct-amount">
        <span className="box-head">
          USDC to withdraw
          <span>
            Balance {usd(free)}{' '}
            <button type="button" className="link" onClick={() => setAmount(dollarsText(free))}>
              Max
            </button>
          </span>
        </span>
        <input id="direct-amount" inputMode="decimal" autoComplete="off" placeholder="0.00" value={amount} onChange={(event) => setAmount(typedAmount(event.target.value, amount))} />
      </label>
      <dl className="kv">
        <div>
          <dt>Fee</dt>
          <dd>{usdExact(poolCost(usdc || 1n, live.pool))}</dd>
        </div>
        <div>
          <dt>Link to this wallet</dt>
          <dd>Public</dd>
        </div>
      </dl>
      {problem && <p className="hint">{problem}</p>}
      {live.pool.insurance < 0n && <p className="warn">The pool is short after a loss. The fee includes your share.</p>}
      {SHARED_RPC_REASON && <p className="warn">Your network provider also reads the fresh wallet, so it can link all three.</p>}
      <button className="wide hot" disabled={busy || !usdc || problem !== undefined || !isAddress(destination.trim())} onClick={() => void act('Withdraw', exit)}>
        Withdraw {usdc ? usd(usdc) : ''}
      </button>
    </div>
  )
}
