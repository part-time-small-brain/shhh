import { grossFor, planFunding, type PrivacyLevel } from '@nameless/core'
import { privacyCash } from '@nameless/rails'
import type { Address } from '@solana/kit'
import { Connection, VersionedTransaction } from '@solana/web3.js'
import { useState } from 'react'
import { ALIAS_RPC_URL, ORIGIN, OWNER_RPC_URL } from './config.ts'
import { parseAmount, usd } from './format.ts'
import { usePlan } from './plan.ts'
import type { MainWallet } from './wallet.ts'

const JOURNAL = 'nameless-funding'
const LEVELS: { level: PrivacyLevel; label: string; spacing: string }[] = [
  { level: 'fast', label: 'Fast', spacing: 'one withdrawal right away' },
  { level: 'balanced', label: 'Balanced', spacing: '3 withdrawals a few minutes apart' },
  { level: 'max', label: 'Max', spacing: '5 withdrawals over a few hours, keep this tab open' },
]

const owner = new Connection(OWNER_RPC_URL, 'confirmed')
const recipient = new Connection(ALIAS_RPC_URL, 'confirmed')

function railOwner(main: MainWallet) {
  return {
    address: main.address,
    signMessage: main.signMessage,
    async signTransaction(transaction: VersionedTransaction) {
      return VersionedTransaction.deserialize(await main.signTransaction(transaction.serialize()))
    },
  }
}

const openSession = (main: MainWallet, alias: Address, plan: string) =>
  privacyCash.open(railOwner(main), {
    connections: { owner, recipient },
    keyBasePath: `${ORIGIN}/circuit2/transaction2`,
    keepOut: [alias],
    origin: ORIGIN,
    plan,
    token: 'USDC',
  })

export function Fund({ main, alias }: { main: MainWallet; alias: Address }) {
  const [amount, setAmount] = useState('')
  const [level, setLevel] = useState<PrivacyLevel>('balanced')
  const funding = usePlan(JOURNAL, { open: (plan) => openSession(main, alias, plan), to: alias, owner, recipient })
  const { plan, ops, busy, status, unknown, pending, finished } = funding
  const deposit = parseAmount(amount, 6)

  return (
    <section>
      <h2>Fund privately</h2>
      {ops.length === 0 && (
        <>
          <p>
            Your wallet deposits USDC into Privacy Cash. Privacy Cash then pays round amounts that differ from your deposit
            to your private account, so nothing on-chain links the two. Your deposit itself is public and analytics firms
            label it as a privacy-pool deposit.
          </p>
          <input placeholder="USDC to deposit" value={amount} onChange={(event) => setAmount(event.target.value)} />
          <div className="row">
            {LEVELS.map((option) => (
              <button
                key={option.level}
                className={option.level === level ? 'selected' : ''}
                onClick={() => {
                  setLevel(option.level)
                  funding.clearPlan()
                }}
              >
                {option.label}
              </button>
            ))}
          </div>
          <p>{LEVELS.find((option) => option.level === level)?.spacing}</p>
          {!plan && (
            <button disabled={busy || !deposit} onClick={() => funding.preview(deposit!, (terms) => planFunding(deposit!, level, terms))}>
              Preview fees and timing
            </button>
          )}
          {plan && (
            <>
              <table>
                <thead>
                  <tr>
                    <th>Arrives</th>
                    <th>Amount</th>
                    <th>Rail fee</th>
                  </tr>
                </thead>
                <tbody>
                  {plan.chunks.map((chunk, i) => (
                    <tr key={i}>
                      <td>{chunk.atMs === 0 ? 'right away' : `after ${Math.round(chunk.atMs / 60_000)} min`}</td>
                      <td>{usd(chunk.amount)}</td>
                      <td>{usd(grossFor(chunk.amount, plan.terms.fee) - chunk.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p>
                Arrives: {usd(plan.chunks.reduce((sum, chunk) => sum + chunk.amount, 0n))}. Rail fees:{' '}
                {usd(plan.chunks.reduce((sum, chunk) => sum + grossFor(chunk.amount, plan.terms.fee) - chunk.amount, 0n))}.
                Left in Privacy Cash under this plan: {usd(plan.deposit - plan.chunks.reduce((sum, chunk) => sum + grossFor(chunk.amount, plan.terms.fee), 0n))}.
                Same token in and out, and amounts plus timing can still narrow who you are in a small crowd.
              </p>
              <button disabled={busy} onClick={funding.start}>
                Deposit {usd(plan.deposit)} and start
              </button>
            </>
          )}
        </>
      )}
      {ops.length > 0 && (
        <>
          <table>
            <tbody>
              {ops.map((op) => (
                <tr key={op.id}>
                  <td>{op.action.kind === 'deposit' ? 'Deposit from your wallet' : 'To your private account'}</td>
                  <td>{usd(op.action.amount)}</td>
                  <td>{op.state}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {unknown && (
            <button disabled={busy} onClick={funding.settle}>
              Check what happened
            </button>
          )}
          {!unknown && pending && (
            <button disabled={busy} onClick={funding.resume}>
              Continue
            </button>
          )}
          {finished && (
            <p>
              Funding finished. What the plan left in Privacy Cash stays there under this plan: keep this browser's site
              data, it holds the only key to it.
            </p>
          )}
        </>
      )}
      {status && <p className="status">{status}</p>}
    </section>
  )
}
