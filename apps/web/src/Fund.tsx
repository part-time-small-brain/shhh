import { type Chunk, grossFor, level, planFunding, planSweep, type PrivacyLevel } from '@shhh/core'
import { openJournal, planMagicBlock, type RailId } from '@shhh/rails'
import { ata, createAta, lockCloseAuthority, openUser, poolKeys, USDC_MINT } from '@shhh/sdk'
import type { Address } from '@solana/kit'
import { Connection, PublicKey } from '@solana/web3.js'
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import type { Account, AccountName } from './accounts.ts'
import { AmountInput, amountProblem } from './AmountInput.tsx'
import { runningSponsor, sendSponsored, sponsorSigner } from './chain.ts'
import { ALIAS_RPC_URL, NIMBUS_GATEWAY_TOKEN, OWNER_RPC_URL } from './config.ts'
import { Crowd } from './Crowd.tsx'
import { errorText, parseAmount, usd, usdUp } from './format.ts'
import { PlanList } from './PlanList.tsx'
import { FUND_LEVELS, fundingRefusal, offeredRails, ONE_BALANCE_PER_WALLET, PAYS_OUT_ITSELF, usdcAccountSetup } from './plans.ts'
import { type Plan, type Quote, quotedPlan, readQuote } from './quote.ts'
import { FUND_APPROVALS, FUND_CHECKLISTS, FUND_COPY, FUND_SEES, LEVELS, SCORE_WORDS, spacing } from './railCopy.ts'
import { mainRailOwner } from './railOwners.ts'
import { RailChoice } from './RailChoice.tsx'
import { openRail, RAILS } from './rails.ts'
import { StepTitle } from './StepTitle.tsx'
import { usePlans } from './usePlans.ts'
import { setUpPredictions } from './world.ts'
import type { MainWallet } from './wallet.ts'

const QUOTE_RETRY_MS = 20_000
const QUOTE_AGE_MS = 10 * 60_000
const EXAMPLE = 50_000_000n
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

const sum = (amounts: bigint[]) => amounts.reduce((total, amount) => total + amount, 0n)
const minutes = (chunk: Chunk) => {
  const total = Math.round(chunk.atMs / 60_000)
  return total < 60 ? `${total} min` : `${Math.floor(total / 60)} h ${total % 60} min`
}

function tryPlan(quote: Quote, deposit: bigint, speed: PrivacyLevel): Plan | string {
  try {
    return quotedPlan(quote, deposit, quote.rail === 'magicblock' ? planMagicBlock(deposit, speed) : planFunding(deposit, speed, quote.terms))
  } catch {
    return 'This amount is too small for this speed'
  }
}

function arrivalText(plan: Plan): string {
  const { arrives } = totals(plan)
  if (!PAYS_OUT_ITSELF[plan.rail]) return `${usd(arrives)} arrives. ${leftover(plan)}`
  return `${usd(arrives)} arrives. ${RAILS[plan.rail].name} pays equal parts, so you send ${usd(plan.deposit)}.`
}

function leftover(plan: Plan): string {
  const { left } = totals(plan)
  const later = planSweep(left, plan.terms, 0) ? 'Withdraw it later.' : 'That is too little to withdraw after the fee.'
  return `${usd(left)} stays in ${RAILS[plan.rail].name} so the amounts don't match. ${later}`
}

function offerOf(plan: Plan, deposit: bigint) {
  const fee = PAYS_OUT_ITSELF[plan.rail] ? plan.terms.fee(deposit) : sum(plan.chunks.map((chunk) => grossFor(chunk.amount, plan.terms.fee) - chunk.amount))
  return { fee, crowd: plan.bits && (PAYS_OUT_ITSELF[plan.rail] ? 0 : Math.round(2 ** Math.min(...plan.bits))) }
}

function totals(plan: Plan) {
  const arrives = sum(plan.chunks.map((chunk) => chunk.amount))
  const gross = sum(plan.chunks.map((chunk) => grossFor(chunk.amount, plan.terms.fee)))
  const weakest = Math.min(...plan.bits!)
  return { arrives, fee: gross - arrives, left: plan.deposit - gross, crowd: Math.round(2 ** weakest), word: SCORE_WORDS[level(weakest)] }
}

type Props = { main: MainWallet; account: Account; visible: boolean; locked?: ReactNode; closed?: string | undefined; room?: bigint | undefined; onOpenPlan: (account: AccountName, open: boolean) => void }

export function Fund({ main, account, visible, locked, closed, room, onOpenPlan }: Props) {
  const alias = account.signer.address
  const forPredictions = account.name === 'predictions'
  const [amount, setAmount] = useState('')
  const [rail, setRail] = useState<RailId>('privacy-cash')
  const [picked, setSpeed] = useState<PrivacyLevel>('max')
  const [choosingRail, setChoosingRail] = useState(false)
  const [review, setReview] = useState<Plan>()
  const [quote, setQuote] = useState<Quote>()
  const [quoteError, setQuoteError] = useState<string>()
  const known = useRef(new Map<RailId, { quote: Quote; at: number }>())
  const [quoteRound, setQuoteRound] = useState(0)
  const [setup, setSetup] = useState<'ready' | 'sponsor'>()
  const [settingUp, setSettingUp] = useState(false)
  const [setupError, setSetupError] = useState<string>()
  const funding = usePlans(journals[account.name], {
    token: 'USDC',
    owner: { address: main.address, rpc: owner },
    recipient,
    to: alias,
    paysOneAccount: true,
    open: (plan, planRail) => openSession(main, account, plan, planRail),
  })
  const { busy, idle, ready, status } = funding
  const keep = (read: Quote) => read.crowd && known.current.set(read.rail, { quote: read, at: Date.now() })
  const planned = useRef(new Map<string, { plan: Plan; at: number }>())
  const requote = () => {
    planned.current.clear()
    setQuoteRound((round) => round + 1)
  }

  // payment sizes are random: every place that shows a plan must show the same one
  function planOnce(from: Quote, amountIn: bigint, level: PrivacyLevel): Plan | string {
    const key = `${from.rail}:${amountIn}:${level}`
    const last = planned.current.get(key)
    if (last && Date.now() - last.at < QUOTE_AGE_MS) return last.plan
    const plan = tryPlan(from, amountIn, level)
    if (typeof plan === 'object' && plan.bits) planned.current.set(key, { plan, at: Date.now() })
    return plan
  }

  useEffect(() => onOpenPlan(account.name, !idle), [account.name, idle, onOpenPlan])

  useEffect(() => {
    if (!visible || locked) return
    let live = true
    let again: ReturnType<typeof setTimeout> | undefined
    setReview(undefined)
    const last = known.current.get(rail)
    setQuote(last && Date.now() - last.at < QUOTE_AGE_MS ? last.quote : undefined)
    setSetup(undefined)
    setQuoteError(undefined)
    Promise.all([readQuote(rail, recipient, 'USDC'), usdcAccountSetup(rail, () => hasUsdcAccount(alias))]).then(
      ([nextQuote, nextSetup]) => {
        if (!live) return
        keep(nextQuote)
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
    () => new Map(quote && deposit ? FUND_LEVELS[quote.rail].map((option) => [option, planOnce(quote, deposit, option)] as const) : []),
    [quote, deposit],
  )
  const example = useMemo(() => (quote && !deposit ? planOnce(quote, EXAMPLE, speed) : undefined), [quote, deposit, speed])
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
        <PlanList flow={funding} from="your wallet" to="your private account" keyOwner="your wallet" holdDeposits={Boolean(locked || closed)} />
        {idle && locked}
        {form && choosingRail && (
          <>
            <StepTitle>Who should carry it?</StepTitle>
            <RailChoice
              name={`rail-${account.name}`}
              offered={offeredRails(NIMBUS_GATEWAY_TOKEN).filter((id) => !forPredictions || !ONE_BALANCE_PER_WALLET[id])}
              picked={rail}
              onPick={setRail}
              deposit={deposit || EXAMPLE}
              onQuote={keep}
              speed={picked}
              recipient={recipient}
              planFor={planOnce}
              offerOf={offerOf}
            />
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
                    <span className="note">{typeof offer === 'object' && `${usdUp(totals(offer).fee)} fee`}</span>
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
              {closed && <p>{closed}</p>}
              {!closed && room !== undefined && chosen && totals(chosen).arrives > room && (
                <p className="warn">The pool takes {usd(room)} more from you. The rest would sit in your private account, and taking it out costs fees.</p>
              )}
              <button className="wide" disabled={!chosen || !ready || setup !== 'ready' || Boolean(closed)} onClick={() => setReview(chosen)}>
                Continue
              </button>
            </div>
          </>
        )}
        {form && review && (
          <>
            <StepTitle>Here's who sees what.</StepTitle>
            <dl className="rows">
              <div>
                <dt>Everyone</dt>
                <dd>{FUND_SEES[review.rail].everyone}</dd>
              </div>
              <div>
                <dt>{name}</dt>
                <dd>{FUND_SEES[review.rail].rail}</dd>
              </div>
              <div>
                <dt>shhh</dt>
                <dd>Your private account and your IP address, never your wallet. We log neither.</dd>
              </div>
              <div>
                <dt>{totals(review).word} privacy</dt>
                <dd>
                  {PAYS_OUT_ITSELF[review.rail]
                    ? 'The payments add up to your deposit minus 0.1%, so anyone can match them.'
                    : `Your weakest payment blends in with about ${totals(review).crowd} comparable deposits from the last 7 days, after penalties for short waits and using the same token in and out. Amounts and timing can still narrow it down.`}
                </dd>
              </div>
            </dl>
            <p>
              You send {usd(review.deposit)}, {usdUp(totals(review).fee)} of it in fees. {arrivalText(review)} {spacing(review.rail, speed)}.
            </p>
            <details>
              <summary>Every payment and the fine print</summary>
              <div className="table-scroll">
                <table>
                  <tbody>
                    {review.chunks.map((chunk, i) => (
                      <tr key={i}>
                        <td>{usd(chunk.amount)}</td>
                        <td>{PAYS_OUT_ITSELF[review.rail] ? `within ${minutes(chunk)}` : `after ${minutes(chunk)}`}</td>
                        <td>{usdUp(grossFor(chunk.amount, review.terms.fee) - chunk.amount)} fee</td>
                        <td>{PAYS_OUT_ITSELF[review.rail] ? 'no crowd' : `blends in with ~${Math.round(2 ** review.bits![i]!)}`}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p>{FUND_COPY[review.rail]} Your deposit itself is public and analytics firms label it as a privacy-pool deposit.</p>
              <ul>
                {FUND_CHECKLISTS[review.rail].map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </details>
            <div className="foot">
              <button className="wide hot" disabled={busy || !ready || Boolean(closed)} onClick={() => void send(review)}>
                Sign and send {usd(review.deposit)}
              </button>
              <p>{FUND_APPROVALS[review.rail]}</p>
              <button className="link" disabled={busy} onClick={() => setReview(undefined)}>
                Back
              </button>
            </div>
          </>
        )}
        {status && <p className="status">{status}</p>}
      </main>
      <FundCrowd plan={form ? (chosen ?? (typeof example === 'object' ? example : undefined)) : undefined} unread={quoteError !== undefined} sending={review !== undefined} open={!idle} paying={paying} />
    </div>
  )
}

function FundCrowd({ plan, unread, sending, open, paying }: { plan: Plan | undefined; unread: boolean; sending: boolean; open: boolean; paying: boolean }) {
  if (open && !paying) return <Crowd others={0} payments={[]} title="Not done yet" text="The plan on this page says what happens next." />
  if (open) return <Crowd others={0} payments={[]} title="On its way" text="Each payment goes out on its own time. You can trade with what has landed." />
  if (!plan) return <Crowd others={0} payments={[]} title="?" text={unread ? "We can't count the crowd right now." : 'How many recent deposits you blend in with.'} />
  const { arrives, crowd, word } = totals(plan)
  if (PAYS_OUT_ITSELF[plan.rail]) return <Crowd others={0} payments={[]} title="0" text={`${word} privacy. The amounts match your deposit, so there's no crowd to hide in.`} />
  if (!sending) return <Crowd others={crowd - 1} payments={[]} title={String(crowd)} text={`${word} privacy. That's about how many recent deposits you blend in with, after penalties for short waits.`} />
  const payments = plan.chunks.map((chunk) => ({ label: `${usd(chunk.amount)}, ${minutes(chunk)}`, at: chunk.atMs }))
  return <Crowd others={0} payments={payments} title={usd(arrives)} text={`Arriving in ${payments.length === 1 ? '1 payment' : `${payments.length} payments`} through ${RAILS[plan.rail].name}.`} />
}
