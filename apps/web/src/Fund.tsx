import { type AliasSigner, planFunding, type PrivacyLevel } from '@nameless/core'
import { openJournal, type RailId } from '@nameless/rails'
import { ata, createAta, lockCloseAuthority, openUser, poolKeys, USDC_MINT, userAccount } from '@nameless/sdk'
import type { Address } from '@solana/kit'
import { Connection, PublicKey } from '@solana/web3.js'
import { useEffect, useState } from 'react'
import { sendSponsored, sponsorSigner } from './chain.ts'
import { ALIAS_RPC_URL, KEY_BASE_PATH, ORIGIN, OWNER_RPC_URL } from './config.ts'
import { parseAmount, usd } from './format.ts'
import { PlanList } from './PlanList.tsx'
import { PlanPreview } from './PlanPreview.tsx'
import { fundingRefusal, usdcAccountSetup } from './plans.ts'
import { mainRailOwner } from './railOwners.ts'
import { RAILS } from './rails.ts'
import { LEVELS, usePlans } from './usePlans.ts'
import type { MainWallet } from './wallet.ts'

const SPONSOR = [
  "Our sponsor sees your private account's trades and your IP, never your wallet, and logs neither (IPs held in memory for rate limits only)",
]
const CHECKLISTS: Record<RailId, string[]> = {
  'privacy-cash': [
    'Proof made in this browser: yes',
    'Wallet and private account use different RPC hosts: yes',
    'The Privacy Cash relayer sees your IP and both sides: a VPN hides your IP from it, but our region rule applies to where you are, not where a VPN exits',
    ...SPONSOR,
  ],
  cloak: [
    'Proof made in this browser: yes, with proving files from storage.googleapis.com that the Cloak SDK checks against pinned hashes; Google sees your IP when they load',
    'Wallet and private account use different RPC hosts: yes',
    "Private from the public, not from Cloak: your wallet registers this plan's viewing key with Cloak and signs every withdrawal request naming your private account, so Cloak knows your wallet funds it. Its relay screens each withdrawal and sees your IP and both sides",
    "Cloak's crowd is tiny (about $1,400 USDC in the pool on 2026-12-05): timing and amounts narrow you down much more than on Privacy Cash",
    "Each withdrawal asks Cloak for a screening quote naming your wallet and your private account, so Cloak's screening provider (likely Range, an analytics firm) gets both. The quote goes on-chain with a field we couldn't decode: whether it reveals your wallet is unchecked until our first mainnet run",
    ...SPONSOR,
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

const openSession = async (main: MainWallet, alias: Address, plan: string, rail: RailId) => {
  const refused = fundingRefusal(rail, Boolean(await recipient.getAccountInfo(new PublicKey(await ata(alias, USDC_MINT)))))
  if (refused) throw new Error(refused)
  return RAILS[rail].open(mainRailOwner(main), {
    connections: { owner, recipient },
    keyBasePath: KEY_BASE_PATH,
    keepOut: [alias],
    origin: ORIGIN,
    plan,
    token: 'USDC',
  })
}

const exists = async (account: Address) => Boolean(await recipient.getAccountInfo(new PublicKey(account)))

async function setupFor(rail: RailId, alias: Address) {
  return usdcAccountSetup(rail, await exists(await ata(alias, USDC_MINT)), await exists(await userAccount(alias)))
}

async function sponsorUsdcAccount(alias: AliasSigner) {
  const sponsor = await sponsorSigner()
  await sendSponsored([
    await openUser(alias, sponsor),
    await createAta(sponsor, alias.address, USDC_MINT),
    lockCloseAuthority(alias, await ata(alias.address, USDC_MINT), (await poolKeys()).pool),
  ])
}

export function Fund({ main, aliasSigner }: { main: MainWallet; aliasSigner: AliasSigner }) {
  const alias = aliasSigner.address
  const [setup, setSetup] = useState<Awaited<ReturnType<typeof setupFor>>>()
  const [setupError, setSetupError] = useState<string>()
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

  useEffect(() => {
    setSetup(undefined)
    void setupFor(rail, alias).then(setSetup, (error: unknown) => setSetupError(String(error)))
  }, [rail, alias])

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
          {setup === 'sponsor' && (
            <p>
              Cloak needs your private account to have a USDC account already. Our sponsor can create it together with
              your pool account and lock it so it can never be closed: no SOL from you, and your wallet stays out of it.{' '}
              <button
                disabled={busy}
                onClick={() =>
                  void sponsorUsdcAccount(aliasSigner)
                    .then(() => setupFor(rail, alias))
                    .then(setSetup, (error: unknown) => setSetupError(error instanceof Error ? error.message : String(error)))
                }
              >
                Set up for Cloak
              </button>
            </p>
          )}
          {setup === 'fund-through-privacy-cash' && (
            <p className="warn">
              Your private account already has a pool account but no USDC account: fund it once through Privacy Cash, whose
              relayer creates it, then Cloak works.
            </p>
          )}
          {setupError && <p className="error">{setupError}</p>}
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
