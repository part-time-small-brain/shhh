import { planFunding, type PrivacyLevel } from '@nameless/core'
import { openJournal, type RailId } from '@nameless/rails'
import { ata, USDC_MINT } from '@nameless/sdk'
import type { Address } from '@solana/kit'
import { Connection, PublicKey } from '@solana/web3.js'
import { useState } from 'react'
import { ALIAS_RPC_URL, KEY_BASE_PATH, ORIGIN, OWNER_RPC_URL } from './config.ts'
import { parseAmount, usd } from './format.ts'
import { PlanList } from './PlanList.tsx'
import { PlanPreview } from './PlanPreview.tsx'
import { mainRailOwner } from './railOwners.ts'
import { RAILS } from './rails.ts'
import { LEVELS, usePlans } from './usePlans.ts'
import type { MainWallet } from './wallet.ts'

const SCREENING_AND_SERVERS = [
  'Range, which runs our sanctions check, knows your wallet uses nameless: against Range your crowd is nameless users, not every depositor of the rail',
  "Our screening server saw your wallet and our sponsor sees your private account's trades, each with your IP. They are separate servers that keep no logs, but we run both and a proxy in front of both could see both: you trust us not to join them",
]
const CHECKLISTS: Record<RailId, string[]> = {
  'privacy-cash': [
    'Proof made in this browser: yes',
    'Wallet and private account use different RPC hosts: yes',
    'The Privacy Cash relayer sees your IP and both sides: a VPN hides your IP from it, but our region rule applies to where you are, not where a VPN exits',
    ...SCREENING_AND_SERVERS,
  ],
  cloak: [
    'Proof made in this browser: yes, with proving files from storage.googleapis.com that the Cloak SDK checks against pinned hashes; Google sees your IP when they load',
    'Wallet and private account use different RPC hosts: yes',
    "Private from the public, not from Cloak: your wallet registers this plan's viewing key with Cloak and signs every withdrawal request naming your private account, so Cloak knows your wallet funds it. Its relay screens each withdrawal and sees your IP and both sides",
    "Cloak's crowd is tiny (about $1,400 USDC in the pool on 2026-12-05): timing and amounts narrow you down much more than on Privacy Cash",
    ...SCREENING_AND_SERVERS,
  ],
}
const COPY: Record<RailId, string> = {
  'privacy-cash':
    'Your wallet deposits USDC into Privacy Cash. Privacy Cash then pays round amounts that differ from your deposit to your private account: no direct on-chain link; amounts and timing can still narrow it, especially with Fast.',
  cloak:
    "Your wallet deposits USDC into Cloak. Cloak's relay then pays round amounts that differ from your deposit to your private account: no direct on-chain link; amounts and timing can still narrow it, and Cloak itself learns the link. Your wallet signs each withdrawal request, so keep the tab open and approve each one when it comes. Fast and Balanced only.",
}
const CLOAK_LEVELS: PrivacyLevel[] = ['fast', 'balanced']

const owner = new Connection(OWNER_RPC_URL, 'confirmed')
const recipient = new Connection(ALIAS_RPC_URL, 'confirmed')
const journal = openJournal('nameless-funding')

async function assertReceivable(alias: Address) {
  if (!(await recipient.getAccountInfo(new PublicKey(await ata(alias, USDC_MINT))))) {
    throw new Error("Cloak does not create your private account's USDC account and your wallet must not: fund it once through Privacy Cash first, which does")
  }
}

const openSession = async (main: MainWallet, alias: Address, plan: string, rail: RailId) => {
  if (rail === 'cloak') await assertReceivable(alias)
  return RAILS[rail].open(mainRailOwner(main), {
    connections: { owner, recipient },
    keyBasePath: KEY_BASE_PATH,
    keepOut: [alias],
    origin: ORIGIN,
    plan,
    token: 'USDC',
  })
}

export function Fund({ main, alias }: { main: MainWallet; alias: Address }) {
  const [amount, setAmount] = useState('')
  const [rail, setRail] = useState<RailId>('privacy-cash')
  const [privacyLevel, setLevel] = useState<PrivacyLevel>('balanced')
  const funding = usePlans(journal, {
    token: 'USDC',
    owner: { address: main.address, rpc: owner },
    recipient,
    to: alias,
    open: (plan, planRail) => openSession(main, alias, plan, planRail),
  })
  const { draft, busy, ready, idle, status } = funding
  const deposit = parseAmount(amount, 6)
  const levels = LEVELS.filter((option) => rail !== 'cloak' || CLOAK_LEVELS.includes(option.level))

  return (
    <section>
      <h2>Fund privately</h2>
      <PlanList flow={funding} from="your wallet" to="your private account" keyOwner="your wallet" />
      {idle && (
        <>
          <div className="row">
            {(Object.keys(RAILS) as RailId[]).map((id) => (
              <button
                key={id}
                className={id === rail ? 'selected' : ''}
                disabled={busy}
                onClick={() => {
                  setRail(id)
                  if (id === 'cloak' && !CLOAK_LEVELS.includes(privacyLevel)) setLevel('balanced')
                  funding.clearDraft()
                }}
              >
                {RAILS[id].name}
              </button>
            ))}
          </div>
          <p>
            {COPY[rail]} Your deposit itself is public and analytics firms label it as a privacy-pool deposit.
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
            {levels.map((option) => (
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
              onClick={() => funding.preview(rail, deposit!, (terms) => planFunding(deposit!, privacyLevel, terms))}
            >
              Preview fees and timing
            </button>
          )}
          {draft && (
            <>
              <PlanPreview plan={draft} checklist={CHECKLISTS[draft.rail]} />
              <button disabled={busy || !ready} onClick={() => funding.start(draft)}>
                Deposit {usd(draft.deposit)} into {RAILS[draft.rail].name} and start
              </button>
            </>
          )}
        </>
      )}
      {status && <p className="status">{status}</p>}
    </section>
  )
}
