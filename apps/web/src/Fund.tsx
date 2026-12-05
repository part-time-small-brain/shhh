import { planFunding, type PrivacyLevel } from '@nameless/core'
import { openJournal, privacyCash } from '@nameless/rails'
import type { Address } from '@solana/kit'
import { Connection } from '@solana/web3.js'
import { useState } from 'react'
import { ALIAS_RPC_URL, KEY_BASE_PATH, ORIGIN, OWNER_RPC_URL } from './config.ts'
import { parseAmount, usd } from './format.ts'
import { PlanList } from './PlanList.tsx'
import { PlanPreview } from './PlanPreview.tsx'
import { mainRailOwner } from './railOwners.ts'
import { LEVELS, usePlans } from './usePlans.ts'
import type { MainWallet } from './wallet.ts'

const CHECKLIST = [
  'Proof made in this browser: yes',
  'Wallet and private account use different RPC hosts: yes',
  'The Privacy Cash relayer sees your IP and both sides: a VPN hides your IP from it, but our region rule applies to where you are, not where a VPN exits',
  'Range, which runs our sanctions check, knows your wallet uses nameless: against Range your crowd is nameless users, not every Privacy Cash depositor',
  "Our screening server saw your wallet and our sponsor sees your private account's trades, each with your IP. They are separate servers that keep no logs, but we run both and a proxy in front of both could see both: you trust us not to join them",
]

const owner = new Connection(OWNER_RPC_URL, 'confirmed')
const recipient = new Connection(ALIAS_RPC_URL, 'confirmed')
const journal = openJournal('nameless-funding')

const openSession = (main: MainWallet, alias: Address, plan: string) =>
  privacyCash.open(mainRailOwner(main), {
    connections: { owner, recipient },
    keyBasePath: KEY_BASE_PATH,
    keepOut: [alias],
    origin: ORIGIN,
    plan,
    token: 'USDC',
  })

export function Fund({ main, alias }: { main: MainWallet; alias: Address }) {
  const [amount, setAmount] = useState('')
  const [privacyLevel, setLevel] = useState<PrivacyLevel>('balanced')
  const funding = usePlans(journal, {
    token: 'USDC',
    owner: { address: main.address, rpc: owner },
    recipient,
    to: alias,
    open: (plan) => openSession(main, alias, plan),
  })
  const { draft, busy, ready, idle, status } = funding
  const deposit = parseAmount(amount, 6)

  return (
    <section>
      <h2>Fund privately</h2>
      <PlanList flow={funding} from="your wallet" to="your private account" keyOwner="your wallet" />
      {idle && (
        <>
          <p>
            Your wallet deposits USDC into Privacy Cash. Privacy Cash then pays round amounts that differ from your deposit
            to your private account: no direct on-chain link; amounts and timing can still narrow it, especially with Fast.
            Your deposit itself is public and analytics firms label it as a privacy-pool deposit.
          </p>
          <input
            placeholder="USDC to deposit"
            value={amount}
            disabled={busy}
            onChange={(event) => {
              setAmount(event.target.value)
              funding.clearDraft()
            }}
          />
          <div className="row">
            {LEVELS.map((option) => (
              <button
                key={option.level}
                className={option.level === privacyLevel ? 'selected' : ''}
                disabled={busy}
                onClick={() => {
                  setLevel(option.level)
                  funding.clearDraft()
                }}
              >
                {option.label}
              </button>
            ))}
          </div>
          <p>{LEVELS.find((option) => option.level === privacyLevel)?.spacing}</p>
          {!draft && (
            <button
              disabled={busy || !ready || !deposit}
              onClick={() => funding.preview(deposit!, (terms) => planFunding(deposit!, privacyLevel, terms))}
            >
              Preview fees and timing
            </button>
          )}
          {draft && (
            <>
              <PlanPreview plan={draft} checklist={CHECKLIST} />
              <button disabled={busy || !ready} onClick={() => funding.start(draft)}>
                Deposit {usd(draft.deposit)} and start
              </button>
            </>
          )}
        </>
      )}
      {status && <p className="status">{status}</p>}
    </section>
  )
}
