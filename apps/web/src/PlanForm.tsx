import { type Chunk, grossFor, planFunding, type PrivacyLevel, type RailTerms } from '@shhh/core'
import { planMagicBlock, type RailId } from '@shhh/rails'
import type { Connection } from '@solana/web3.js'
import { useEffect, useMemo, useState } from 'react'
import { amountProblem, typedAmount } from './AmountInput.tsx'
import { dollarsText, errorText, parseAmount, usd, usdUp } from './format.ts'
import { FundCosts, feeOf, totals } from './FundReview.tsx'
import { PAYS_OUT_ITSELF } from './plans.ts'
import { type Plan, type Quote, quotedPlan, readQuote } from './quote.ts'
import { LEVELS, spacing } from './railCopy.ts'
import { RailChoice } from './RailChoice.tsx'
import { RAILS } from './rails.ts'
import { StepTitle } from './StepTitle.tsx'
import type { usePlans } from './usePlans.ts'

const EXAMPLE = 50_000_000n
export const EXIT_MATCHES = 'What arrives is what you send minus the fee, so anyone can match the two.'
const QUOTE_AGE_MS = 5 * 60_000
const QUOTE_RETRY_MS = 20_000
const ALL_LEVELS: Record<RailId, readonly PrivacyLevel[]> = { 'privacy-cash': ['max', 'fast'], cloak: ['max', 'fast'], nimbus: ['max', 'fast'], magicblock: ['max', 'fast'] }

// an exit's last payment takes everything the others leave
function payOutAll(chunks: Chunk[], deposit: bigint, { fee }: RailTerms): Chunk[] {
  const others = chunks.slice(0, -1)
  const room = deposit - others.reduce((total, { amount }) => total + grossFor(amount, fee), 0n)
  return [...others, { ...chunks.at(-1)!, amount: room - fee(room) }]
}

const planChunks = (rail: RailId, deposit: bigint, level: PrivacyLevel, terms: RailTerms): Chunk[] =>
  rail === 'magicblock' ? planMagicBlock(deposit, level) : payOutAll(planFunding(deposit, level, terms), deposit, terms)

export function exitPlan(quote: Quote, amount: bigint, level: PrivacyLevel, sharedRpc: string | undefined): Plan | string {
  try {
    return quotedPlan(quote, amount, planChunks(quote.rail, amount, level, quote.terms), sharedRpc)
  } catch {
    return 'This amount is too small for this speed'
  }
}

type Props = {
  name: string
  flow: ReturnType<typeof usePlans>
  busy: boolean
  offered: RailId[]
  rail: RailId
  onRail: (rail: RailId) => void
  note: (rail: RailId) => string
  amount: string
  onAmount: (amount: string) => void
  level: PrivacyLevel
  onLevel: (level: PrivacyLevel) => void
  held: bigint | undefined
  recipient: Connection
  canStart: boolean
  extras: (deposit: bigint) => { label: string; cost: bigint }[]
  onPlan: (plan: Plan | undefined) => void
}

export function PlanForm({ name, flow, busy, offered, rail, onRail, note, amount, onAmount, level, onLevel, held, recipient, canStart, extras, onPlan }: Props) {
  const [choosing, setChoosing] = useState(false)
  const [quotes, setQuotes] = useState<Partial<Record<RailId, Quote>>>({})
  const [quoteError, setQuoteError] = useState<string>()
  const [round, setRound] = useState(0)
  const deposit = parseAmount(amount, 6)
  const quote = quotes[rail]

  const planFor = (from: Quote, amount: bigint, speed: PrivacyLevel) => exitPlan(from, amount, speed, flow.sharedRpc)

  useEffect(() => {
    const timer = setInterval(() => setQuotes({}), QUOTE_AGE_MS)
    return () => clearInterval(timer)
  }, [])

  useEffect(() => {
    if (quote) return
    let retry: ReturnType<typeof setTimeout> | undefined
    readQuote(rail, recipient, 'USDC')
      .catch(() => readQuote(rail, recipient, 'USDC', false))
      .then(
        (read) => {
          setQuoteError(undefined)
          setQuotes((now) => ({ ...now, [rail]: read }))
        },
        (error: unknown) => {
          setQuoteError(errorText(error))
          retry = setTimeout(() => setRound((n) => n + 1), QUOTE_RETRY_MS)
        },
      )
    return () => clearTimeout(retry)
  }, [rail, quote, round])

  const plans = useMemo(
    () => new Map(LEVELS.map(({ level: option }) => [option, quote && deposit ? planFor(quote, deposit, option) : undefined] as const)),
    [quote, deposit],
  )
  const offer = plans.get(level)
  const chosen = typeof offer === 'object' ? offer : undefined
  const overspent = held !== undefined && deposit !== undefined && deposit > held

  useEffect(() => onPlan(chosen), [chosen])

  if (choosing) {
    return (
      <>
        <StepTitle>Who should carry it?</StepTitle>
        <RailChoice
          name={`exit-rail-${name}`}
          offered={offered}
          picked={rail}
          onPick={onRail}
          deposit={deposit || EXAMPLE}
          onQuote={(read) => setQuotes((now) => ({ ...now, [read.rail]: read }))}
          speed={level}
          recipient={recipient}
          planFor={planFor}
          feeOf={feeOf}
          levels={ALL_LEVELS}
          note={note}
        />
        <button className="wide" onClick={() => setChoosing(false)}>
          Use {RAILS[rail].name}
        </button>
      </>
    )
  }

  return (
    <>
      <label className="box" htmlFor={`exit-amount-${name}`}>
        <span className="box-head">
          USDC to withdraw
          {held !== undefined && (
            <span>
              Balance {usd(held)}{' '}
              <button type="button" className="link" disabled={busy || held === 0n} onClick={() => onAmount(dollarsText(held))}>
                Max
              </button>
            </span>
          )}
        </span>
        <input
          id={`exit-amount-${name}`}
          inputMode="decimal"
          autoComplete="off"
          placeholder="0.00"
          value={amount}
          disabled={busy}
          onChange={(event) => onAmount(typedAmount(event.target.value, amount))}
        />
      </label>
      <fieldset disabled={busy}>
        <legend>How fast</legend>
        {LEVELS.map(({ level: option, label }) => {
          const planned = plans.get(option)
          return (
            <label key={option} className="choice">
              <input type="radio" name={`exit-speed-${name}`} checked={option === level} onChange={() => onLevel(option)} />
              <strong>{label}</strong>
              <span className="note">{typeof planned === 'object' && `${usdUp(totals(planned).fee)} fee`}</span>
              <span className="more">{typeof planned === 'string' ? planned : spacing(rail, option)}</span>
            </label>
          )
        })}
        <p className="through">
          Through {RAILS[rail].name}. {note(rail)}.{' '}
          <button className="link" onClick={() => setChoosing(true)}>
            Change
          </button>
        </p>
      </fieldset>
      {chosen && !overspent && (
        <>
          <FundCosts plan={chosen} landing={undefined} extras={extras(chosen.deposit)} />
          <p className="hint">{chosen.sharedRpc ? `${chosen.sharedRpc} ${EXIT_MATCHES}` : EXIT_MATCHES}</p>
        </>
      )}
      <div className="foot">
        <p>
          {quoteError
            ? `No quote yet: ${quoteError}. Trying again.`
            : (amountProblem(amount) ?? (overspent ? `You have ${usd(held!)}.` : quote ? undefined : 'Loading…'))}
        </p>
        <p className="hint">{PAYS_OUT_ITSELF[rail] ? 'You can close this tab once it starts.' : 'Closing this tab pauses the payments until you come back.'}</p>
        <button className="wide" disabled={busy || !flow.ready || !chosen || overspent || !canStart} onClick={() => void flow.start(chosen!).then(() => setQuotes({}))}>
          Send {chosen ? usd(totals(chosen).arrives) : ''}
        </button>
      </div>
    </>
  )
}
