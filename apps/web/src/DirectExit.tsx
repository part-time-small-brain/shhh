import { poolKeys, withdraw } from '@shhh/sdk'
import { type Address, address, type Instruction, isAddress } from '@solana/kit'
import { useState } from 'react'
import type { Account } from './accounts.ts'
import { aliasRpc, assertFreshExit, exitUsdcAccount } from './chain.ts'
import { parseAmount } from './format.ts'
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

export function DirectExit({ main, funder, account: { signer: alias, other }, pool: { live, health, waitsForMark, busy, status, act } }: Props) {
  const [destination, setDestination] = useState('')
  const [amount, setAmount] = useState('')
  const usdc = parseAmount(amount, 6)

  async function exit(): Promise<Instruction[]> {
    const wallet = address(destination.trim())
    await assertFreshExit(wallet, main, funder, alias.address, other, () => answerWithin(destinationPayers(aliasRpc, wallet), LOOKUP_WAIT_MS, "your private account's RPC"))
    return [await withdraw(alias, await poolKeys(), live!.phoenix, await exitUsdcAccount(wallet), usdc!)]
  }

  return (
    <section id="exit">
      <h2>Exit to a fresh wallet</h2>
      <p>Sends USDC from the pool straight to a wallet you name.</p>
      <p className="warn">
        On-chain this links your private account to that wallet. Your main wallet has no direct on-chain link to it;
        amounts and timing can still narrow it, especially with Quickly. Use a wallet that never touched your main wallet, let
        funds rest first, and don't exit exactly what you deposited.
      </p>
      <div className="field">
        <input className="wide" placeholder="fresh wallet address" value={destination} onChange={(event) => setDestination(event.target.value)} />
        <input placeholder="USDC amount" value={amount} onChange={(event) => setAmount(event.target.value)} />
        <button
          disabled={busy || waitsForMark || !live || !isAddress(destination.trim()) || !usdc || !health || usdc > health.free}
          onClick={() => act('Exit', exit)}
        >
          Exit
        </button>
      </div>
      {status && <p className="status">{status}</p>}
    </section>
  )
}
