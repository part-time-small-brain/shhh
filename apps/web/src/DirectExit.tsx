import { poolKeys, withdraw } from '@shhh/sdk'
import { type Address, address, type Instruction, isAddress } from '@solana/kit'
import { useState } from 'react'
import { typedAmount } from './AmountInput.tsx'
import type { Account } from './accounts.ts'
import { aliasRpc, assertFreshExit, exitUsdcAccount } from './chain.ts'
import { SHARED_RPC_REASON } from './config.ts'
import { parseAmount, usd } from './format.ts'
import { destinationPayers } from './owner.ts'
import { answerWithin } from './plans.ts'
import type { Pool } from './usePool.ts'
import type { MainWallet } from './wallet.ts'

const LOOKUP_WAIT_MS = 10_000

type Props = {
  main: MainWallet
  funder: Address | undefined
  account: Account
  pool: Pool
}

export function DirectExit({ main, funder, account: { signer: alias, other }, pool: { live, health, waitsForMark, pollError, blocked, busy, status, act } }: Props) {
  const [destination, setDestination] = useState('')
  const [amount, setAmount] = useState('')
  const usdc = parseAmount(amount, 6)

  async function exit(): Promise<Instruction[]> {
    const wallet = address(destination.trim())
    await assertFreshExit(wallet, main, funder, alias.address, other, () => answerWithin(destinationPayers(aliasRpc, wallet), LOOKUP_WAIT_MS, "your private account's RPC"))
    return [await withdraw(alias, await poolKeys(), live!.phoenix, await exitUsdcAccount(wallet), usdc!)]
  }

  return (
    <section className="split">
      <h2>Or straight from the pool</h2>
      <div>
        <p>
          {health ? `You can take out ${usd(health.free)}.` : live ? 'You have nothing in the pool.' : blocked ? "Trading isn't available where you are." : pollError ? "Can't read the pool right now." : 'Loading…'}
        </p>
        {waitsForMark && <p className="warn">Phoenix's mark is stale: withdrawals with open positions wait until it updates.</p>}
        {live && live.pool.insurance < 0n && (
          <p className="warn">The pool is short after a loss, and each withdrawal takes a share of it. The amount above already counts yours.</p>
        )}
        <p className="warn">This links your private account to that wallet on-chain.</p>
        {SHARED_RPC_REASON && <p className="warn">This RPC also reads the fresh wallet, so it can link all three.</p>}
        <div className="field">
          <input className="wide" placeholder="fresh wallet address" value={destination} onChange={(event) => setDestination(event.target.value)} />
          <input inputMode="decimal" placeholder="USDC amount" value={amount} onChange={(event) => setAmount(typedAmount(event.target.value, amount))} />
          <button disabled={busy || waitsForMark || !live || !isAddress(destination.trim()) || !usdc || !health || usdc > health.free} onClick={() => act('Exit', exit)}>
            Exit
          </button>
        </div>
        {status && <p role="status">{status}</p>}
      </div>
    </section>
  )
}
