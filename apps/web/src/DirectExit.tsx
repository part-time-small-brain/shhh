import { ata, type PhoenixAccounts, poolKeys, USDC_MINT, withdraw } from '@nameless/sdk'
import { type Address, address, type Instruction, isAddress, type TransactionPartialSigner } from '@solana/kit'
import { useState } from 'react'
import { aliasRpc, assertFreshExit, exitUsdcAccount } from './chain.ts'
import { parseAmount } from './format.ts'
import { earliestFunder } from './owner.ts'
import { answerWithin } from './plans.ts'
import type { MainWallet } from './wallet.ts'

const LOOKUP_WAIT_MS = 10_000

type Props = {
  main: MainWallet
  funder: Address | undefined
  alias: TransactionPartialSigner
  phoenix: PhoenixAccounts
  free: bigint | undefined
  blocked: boolean
  act: (label: string, build: () => Promise<Instruction[]>) => void
}

export function DirectExit({ main, funder, alias, phoenix, free, blocked, act }: Props) {
  const [destination, setDestination] = useState('')
  const [amount, setAmount] = useState('')
  const usdc = parseAmount(amount, 6)

  async function exit(): Promise<Instruction[]> {
    const wallet = address(destination.trim())
    await assertFreshExit(wallet, main, funder, alias.address, () =>
      answerWithin(
        Promise.all([earliestFunder(aliasRpc, wallet), ata(wallet, USDC_MINT).then((account) => earliestFunder(aliasRpc, account))]),
        LOOKUP_WAIT_MS,
        "your private account's RPC",
      ),
    )
    return [await withdraw(alias, await poolKeys(), phoenix, await exitUsdcAccount(wallet), usdc!)]
  }

  return (
    <section id="exit">
      <h2>
        <span className="step">4</span>Exit to a fresh wallet
      </h2>
      <p>Sends USDC from the pool straight to a wallet you name.</p>
      <p className="warn">
        On-chain this links your private account to that wallet. Your main wallet has no direct on-chain link to it;
        amounts and timing can still narrow it, especially with Fast. Use a wallet that never touched your main wallet, let
        funds rest first, and don't exit exactly what you deposited.
      </p>
      <div className="field">
        <input className="wide" placeholder="fresh wallet address" value={destination} onChange={(event) => setDestination(event.target.value)} />
        <input placeholder="USDC amount" value={amount} onChange={(event) => setAmount(event.target.value)} />
        <button
          disabled={blocked || !isAddress(destination.trim()) || !usdc || free === undefined || usdc > free}
          onClick={() => act('Exit', exit)}
        >
          Exit
        </button>
      </div>
    </section>
  )
}
