import { planFunding, type PrivacyLevel } from '@nameless/core'
import { privacyCash } from '@nameless/rails'
import type { Address } from '@solana/kit'
import { Connection } from '@solana/web3.js'
import { useState } from 'react'
import { ALIAS_RPC_URL, ORIGIN, OWNER_RPC_URL } from './config.ts'
import { parseAmount, usd } from './format.ts'
import { LEVELS, usePlan } from './plan.ts'
import { PlanPreview } from './PlanPreview.tsx'
import { mainRailOwner } from './railOwners.ts'
import type { MainWallet } from './wallet.ts'

const JOURNAL = 'nameless-funding'
const CHECKLIST = [
  'Proof made in this browser: yes',
  'Wallet and private account use different RPC hosts: yes',
  'The Privacy Cash relayer sees your IP and both sides: a VPN hides your IP from it, but our region rule applies to where you are, not where a VPN exits',
  'Range, which runs our sanctions check, knows your wallet uses nameless: against Range your crowd is nameless users, not every Privacy Cash depositor',
  "Our screening server saw your wallet and our sponsor sees your private account's trades, each with your IP. They are separate servers that keep no logs, but we run both and a proxy in front of both could see both: you trust us not to join them",
]

const owner = new Connection(OWNER_RPC_URL, 'confirmed')
const recipient = new Connection(ALIAS_RPC_URL, 'confirmed')

const openSession = (main: MainWallet, alias: Address, plan: string) =>
  privacyCash.open(mainRailOwner(main), {
    connections: { owner, recipient },
    keyBasePath: `${ORIGIN}/circuit2/transaction2`,
    keepOut: [alias],
    origin: ORIGIN,
    plan,
    token: 'USDC',
  })

export function Fund({ main, alias }: { main: MainWallet; alias: Address }) {
  const [amount, setAmount] = useState('')
  const [privacyLevel, setLevel] = useState<PrivacyLevel>('balanced')
  const funding = usePlan(JOURNAL, { open: (plan) => openSession(main, alias, plan), to: alias, owner, recipient })
  const { plan, ops, busy, status, unknown, pending, finished, stalled } = funding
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
                className={option.level === privacyLevel ? 'selected' : ''}
                onClick={() => {
                  setLevel(option.level)
                  funding.clearPlan()
                }}
              >
                {option.label}
              </button>
            ))}
          </div>
          <p>{LEVELS.find((option) => option.level === privacyLevel)?.spacing}</p>
          {!plan && (
            <button disabled={busy || !deposit} onClick={() => funding.preview(deposit!, (terms) => planFunding(deposit!, privacyLevel, terms))}>
              Preview fees and timing
            </button>
          )}
          {plan && (
            <>
              <PlanPreview plan={plan} checklist={CHECKLIST} />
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
          {funding.refused && (
            <p className="warn">
              Privacy Cash refused a withdrawal in this plan. The funds stay in Privacy Cash under this plan; this app cannot
              send them elsewhere yet.
            </p>
          )}
          {stalled && (
            <>
              <p>The deposit did not go through, so nothing moved.</p>
              <button disabled={busy} onClick={funding.discard}>
                Start over
              </button>
            </>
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
