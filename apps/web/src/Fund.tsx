import type { PrivacyLevel } from '@shhh/core'
import { openJournal, type RailId } from '@shhh/rails'
import { ata, createAta, lockCloseAuthority, openUser, poolKeys, USDC_MINT } from '@shhh/sdk'
import type { Address } from '@solana/kit'
import { Connection, PublicKey } from '@solana/web3.js'
import { type ReactNode, useEffect, useMemo, useState } from 'react'
import type { Account, AccountName } from './accounts.ts'
import { AmountInput, amountProblem } from './AmountInput.tsx'
import { runningSponsor, sendSponsored, sponsorSigner } from './chain.ts'
import { ALIAS_RPC_URL, NIMBUS_GATEWAY_TOKEN, OWNER_RPC_URL, SHARED_RPC_REASON } from './config.ts'
import { errorText, parseAmount, usd } from './format.ts'
import { arrivalText, FundCrowd, FundReview, totals } from './FundReview.tsx'
import { PlanList } from './PlanList.tsx'
import { FUND_LEVELS, fundingRefusal, offeredRails, ONE_BALANCE_PER_WALLET, usdcAccountSetup } from './plans.ts'
import { fundingPlan, type Plan, type Quote, readQuote } from './quote.ts'
import { LEVELS, railFacts, spacing } from './railCopy.ts'
import { mainRailOwner } from './railOwners.ts'
import { openRail, RAILS } from './rails.ts'
import { StepTitle } from './StepTitle.tsx'
import { usePlans } from './usePlans.ts'
import { setUpPredictions } from './world.ts'
import type { MainWallet } from './wallet.ts'

const QUOTE_RETRY_MS = 20_000
const QUOTE_AGE_MS = 10 * 60_000
const owner = new Connection(OWNER_RPC_URL, 'confirmed')
const recipient = new Connection(ALIAS_RPC_URL, 'confirmed')
const journals = { trading: openJournal('shhh-funding'), predictions: openJournal('shhh-funding-predictions') }

const knownUsdcAccounts = new Set<Address>()

async function hasUsdcAccount(alias: Address): Promise<boolean> {
  if (!knownUsdcAccounts.has(alias) && (await recipient.getAccountInfo(new PublicKey(await ata(alias, USDC_MINT))))) knownUsdcAccounts.add(alias)
  return knownUsdcAccounts.has(alias)
}

const openSession = async (main: MainWallet, { signer, other }: Account, plan: string, rail: RailId) => {
  const refused = await fundingRefusal(rail, () => hasUsdcAccount(signer.address))
  if (refused) throw new Error(refused)
  return openRail(rail, mainRailOwner(main), { connections: { owner, recipient }, keepOut: [signer.address, other], plan, token: 'USDC' })
}

async function sponsorUsdcAccount({ name, signer: alias }: Account) {
  if (name === 'predictions') {
    const payer = await runningSponsor('/predictions/sponsor')
    if (!payer) throw new Error('predictions are off')
    return setUpPredictions(alias, payer)
  }
  const sponsor = await sponsorSigner()
  await sendSponsored([
    await openUser(alias, sponsor),
    await createAta(sponsor, alias.address, USDC_MINT),
    lockCloseAuthority(alias, await ata(alias.address, USDC_MINT), (await poolKeys()).pool),
  ])
}

type Props = { main: MainWallet; account: Account; visible: boolean; locked?: ReactNode; onOpenPlan: (account: AccountName, open: boolean) => void }

export function Fund({ main, account, visible, locked, onOpenPlan }: Props) {
  const alias = account.signer.address
  const forPredictions = account.name === 'predictions'
  const [amount, setAmount] = useState('40')
  const [rail, setRail] = useState<RailId>('privacy-cash')
  const [picked, setSpeed] = useState<PrivacyLevel>('max')
  const [choosingRail, setChoosingRail] = useState(false)
  const [review, setReview] = useState<Plan>()
  const [quote, setQuote] = useState<Quote>()
  const [quoteError, setQuoteError] = useState<string>()
  const [quoteRound, setQuoteRound] = useState(0)
  const [setup, setSetup] = useState<'ready' | 'sponsor'>()
  const [settingUp, setSettingUp] = useState(false)
  const [setupError, setSetupError] = useState<string>()
  const funding = usePlans(journals[account.name], {
    token: 'USDC',
    owner: { address: main.address, rpc: owner },
    recipient,
    sharedRpc: SHARED_RPC_REASON,
    to: alias,
    paysOneAccount: true,
    open: (plan, planRail) => openSession(main, account, plan, planRail),
  })
  const { busy, idle, ready, status } = funding
  const requote = () => setQuoteRound((round) => round + 1)

  useEffect(() => onOpenPlan(account.name, !idle), [account.name, idle, onOpenPlan])

  useEffect(() => {
    if (!visible || locked) return
    let live = true
    let again: ReturnType<typeof setTimeout> | undefined
    setReview(undefined)
    setQuote(undefined)
    setSetup(undefined)
    setQuoteError(undefined)
    Promise.all([readQuote(rail, recipient, 'USDC'), usdcAccountSetup(rail, () => hasUsdcAccount(alias))]).then(
      ([nextQuote, nextSetup]) => {
        if (!live) return
        setQuote(nextQuote)
        setSetup(nextSetup)
        again = setTimeout(requote, QUOTE_AGE_MS)
      },
      (error: unknown) => {
        if (!live) return
        setQuoteError(errorText(error))
        again = setTimeout(requote, QUOTE_RETRY_MS)
      },
    )
    return () => {
      live = false
      clearTimeout(again)
    }
  }, [rail, alias, quoteRound, visible, Boolean(locked)])

  const deposit = parseAmount(amount, 6)
  const speeds = LEVELS.filter((option) => FUND_LEVELS[rail].includes(option.level))
  const speed = speeds.some((option) => option.level === picked) ? picked : 'fast'
  const plans = useMemo(
    () => new Map(quote && deposit ? FUND_LEVELS[quote.rail].map((option) => [option, fundingPlan(quote, deposit, option)] as const) : []),
    [quote, deposit],
  )
  const plan = review ?? plans.get(speed)
  const chosen = typeof plan === 'object' ? plan : undefined
  const name = RAILS[chosen?.rail ?? rail].name

  function setUpForCloak() {
    setSettingUp(true)
    setSetupError(undefined)
    void sponsorUsdcAccount(account)
      .then(requote, (error: unknown) => setSetupError(`Set-up failed: ${errorText(error)}`))
      .finally(() => setSettingUp(false))
  }

  async function send(sending: Plan) {
    await funding.start(sending)
    requote()
  }

  const form = idle && !locked
  const paying = funding.plans.some((plan) => plan.next.kind === 'withdraw')

  return (
    <div className="fund">
      <main>
        <PlanList flow={funding} from="your wallet" to="your private account" keyOwner="your wallet" />
        {idle && locked}
        {form && choosingRail && (
          <>
            <StepTitle>Who should carry it?</StepTitle>
            <fieldset>
              <legend>Privacy service</legend>
              {offeredRails(NIMBUS_GATEWAY_TOKEN).filter((id) => !forPredictions || !ONE_BALANCE_PER_WALLET[id]).map((id) => (
                <label key={id} className="choice">
                  <input type="radio" name={`rail-${account.name}`} checked={id === rail} onChange={() => setRail(id)} />
                  <strong>{RAILS[id].name}</strong>
                  <span className="note">{railFacts(id).tag}</span>
                  <span className="more">{railFacts(id).text}</span>
                </label>
              ))}
            </fieldset>
            <button className="wide" onClick={() => setChoosingRail(false)}>
              Use {RAILS[rail].name}
            </button>
          </>
        )}
        {form && !choosingRail && !review && (
          <>
            <h1>
              <label htmlFor={`amount-${account.name}`}>Move</label>{' '}
              <AmountInput id={`amount-${account.name}`} value={amount} onChange={setAmount} />{' '}
              to your {forPredictions ? 'predictions' : 'private'} account.
            </h1>
            <fieldset>
              <legend>How fast</legend>
              {speeds.map(({ level: option, label }) => {
                const offer = plans.get(option)
                return (
                  <label key={option} className="choice">
                    <input type="radio" name={`speed-${account.name}`} checked={option === speed} onChange={() => setSpeed(option)} />
                    <strong>{label}</strong>
                    <span className="note">{typeof offer === 'object' && `${usd(totals(offer).fee)} fee`}</span>
                    <span className="more">{typeof offer === 'string' ? offer : spacing(rail, option)}</span>
                  </label>
                )
              })}
              <p className="through">
                Through {name}.{' '}
                <button className="link" onClick={() => setChoosingRail(true)}>
                  Change
                </button>
              </p>
            </fieldset>
            {setup === 'sponsor' && (
              <div className="warn">
                <p>
                  Cloak needs your private account to have a USDC account already. Our sponsor can create it{forPredictions ? ' and lock it for good' : ' together with your pool account and lock it so only the pool program could close it'}: no SOL from you, and your wallet stays out of it. The
                  set-up is public and Cloak's crowd is tiny, so its timing can narrow you down: do it well before you deposit.
                </p>
                <button disabled={settingUp} onClick={setUpForCloak}>
                  {settingUp ? 'Setting up…' : 'Set up for Cloak'}
                </button>
                {setupError && <p className="error">{setupError}</p>}
              </div>
            )}
            <div className="foot">
              <p>
                {quoteError
                  ? `Can't quote this yet: ${quoteError}. Trying again shortly.`
                  : amountProblem(amount) ?? (quote ? chosen && arrivalText(chosen) : 'Reading fees and the crowd…')}
              </p>
              <button className="wide" disabled={!chosen || !ready || setup !== 'ready'} onClick={() => setReview(chosen)}>
                Continue
              </button>
            </div>
          </>
        )}
        {form && review && (
          <FundReview review={review} speed={speed} busy={busy} ready={ready} onSend={() => void send(review)} onBack={() => setReview(undefined)} />
        )}
        {status && <p className="status">{status}</p>}
      </main>
      <FundCrowd plan={form ? chosen : undefined} sending={review !== undefined} open={!idle} paying={paying} />
    </div>
  )
}
