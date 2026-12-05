import type { AliasSigner, PrivacyLevel } from '@nameless/core'
import { openJournal, type RailId } from '@nameless/rails'
import { ata, createAta, lockCloseAuthority, openUser, poolKeys, USDC_MINT } from '@nameless/sdk'
import type { Address } from '@solana/kit'
import { Connection, PublicKey } from '@solana/web3.js'
import { useEffect, useState } from 'react'
import { sendSponsored, sponsorSigner } from './chain.ts'
import { ALIAS_RPC_URL, NIMBUS_GATEWAY_TOKEN, OWNER_RPC_URL } from './config.ts'
import { errorText, parseAmount, usd } from './format.ts'
import { PlanList } from './PlanList.tsx'
import { PlanPreview, planLevel } from './PlanPreview.tsx'
import { FUND_LEVELS, fundingRefusal, offeredRails, usdcAccountSetup } from './plans.ts'
import { FUND_CHECKLISTS, FUND_COPY, FUND_NOTES, LEVELS, spacing } from './railCopy.ts'
import { RailPicker } from './RailPicker.tsx'
import { mainRailOwner } from './railOwners.ts'
import { openRail, RAILS } from './rails.ts'
import { planChunks, usePlans } from './usePlans.ts'
import type { MainWallet } from './wallet.ts'

const owner = new Connection(OWNER_RPC_URL, 'confirmed')
const recipient = new Connection(ALIAS_RPC_URL, 'confirmed')
const journal = openJournal('nameless-funding')

const hasUsdcAccount = async (alias: Address) => Boolean(await recipient.getAccountInfo(new PublicKey(await ata(alias, USDC_MINT))))

const openSession = async (main: MainWallet, alias: Address, plan: string, rail: RailId) => {
  const refused = await fundingRefusal(rail, () => hasUsdcAccount(alias))
  if (refused) throw new Error(refused)
  return openRail(rail, mainRailOwner(main), { connections: { owner, recipient }, keepOut: [alias], plan, token: 'USDC' })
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
  const [setup, setSetup] = useState<Awaited<ReturnType<typeof usdcAccountSetup>>>()
  const [setupError, setSetupError] = useState<string>()
  const [settingUp, setSettingUp] = useState(false)
  const [sponsored, setSponsored] = useState(0)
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
  const levels = LEVELS.filter((option) => FUND_LEVELS[rail].includes(option.level))

  useEffect(() => {
    let live = true
    setSetup(undefined)
    setSetupError(undefined)
    usdcAccountSetup(rail, () => hasUsdcAccount(alias)).then(
      (value) => {
        if (live) setSetup(value)
      },
      (error: unknown) => {
        if (live) setSetupError(errorText(error))
      },
    )
    return () => {
      live = false
    }
  }, [rail, alias, sponsored])

  function setUpForCloak() {
    setSettingUp(true)
    setSetupError(undefined)
    void sponsorUsdcAccount(aliasSigner)
      .then(() => setSponsored((count) => count + 1), (error: unknown) => setSetupError(errorText(error)))
      .finally(() => setSettingUp(false))
  }

  return (
    <section id="fund">
      <h2>
        <span className="step">2</span>Fund privately
      </h2>
      <PlanList flow={funding} from="your wallet" to="your private account" keyOwner="your wallet" />
      {idle && (
        <>
          <RailPicker
            offered={offeredRails(NIMBUS_GATEWAY_TOKEN)}
            picked={rail}
            disabled={busy}
            onPick={(id) => {
              setRail(id)
              if (!FUND_LEVELS[id].includes(privacyLevel)) setLevel('balanced')
              funding.clearDraft()
            }}
            notes={(id) => FUND_NOTES[id]}
            score={draft && { rail: draft.rail, level: planLevel(draft) }}
          />
          <p>
            {FUND_COPY[rail]} Your deposit itself is public and analytics firms label it as a privacy-pool deposit.
          </p>
          {setup === 'sponsor' && (
            <>
              <p className="warn">
                Cloak needs your private account to have a USDC account already. Our sponsor can create it together with
                your pool account and lock it so only the pool program could close it: no SOL from you, and your wallet
                stays out of it. The set-up is public and Cloak's crowd is tiny, so its timing can narrow you down: do it
                well before you deposit.
              </p>
              <button disabled={busy || settingUp} onClick={setUpForCloak}>
                {settingUp ? 'Setting up…' : 'Set up for Cloak'}
              </button>
            </>
          )}
          {setupError && <p className="error">{setupError}</p>}
          <h3>Amount and privacy level</h3>
          <div className="field">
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
          </div>
          <p className="hint">{spacing(rail, privacyLevel)}</p>
          {!draft && (
            <button
              disabled={busy || !ready || !deposit}
              onClick={() => funding.preview(rail, deposit!, (terms) => planChunks(rail, deposit!, privacyLevel, terms))}
            >
              Preview fees and timing
            </button>
          )}
          {draft && (
            <>
              <PlanPreview plan={draft} checklist={FUND_CHECKLISTS[draft.rail]} />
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
