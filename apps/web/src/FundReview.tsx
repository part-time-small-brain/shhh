import { type Chunk, grossFor, level, planSweep, type PrivacyLevel } from '@shhh/core'
import { depositCredit, type Pool } from '@shhh/sdk'
import type { RailId } from '@shhh/rails'
import { Crowd } from './Crowd.tsx'
import { usd, usdExact, usdUp } from './format.ts'
import { PAYS_OUT_ITSELF } from './plans.ts'
import type { Plan } from './quote.ts'
import { checksFor, FUND_APPROVALS, FUND_CHECKLISTS, FUND_COPY, FUND_SEES, SCORE_WORDS, spacing } from './railCopy.ts'
import { RAILS } from './rails.ts'
import { StepTitle } from './StepTitle.tsx'

const RAIL_SOL: Record<RailId, string> = {
  'privacy-cash': 'network fee only',
  cloak: '~0.004 SOL rent',
  nimbus: '~0.003 SOL, first time',
  magicblock: '0.00453928 SOL',
}
const HOUR = 3_600_000
const SUM_LINK = 'The payments add up to your deposit minus 0.1%, so anyone can match them.'

const sum = (amounts: bigint[]) => amounts.reduce((total, amount) => total + amount, 0n)
const minutes = (chunk: Chunk) => {
  const total = Math.round(chunk.atMs / 60_000)
  return total < 60 ? `${total} min` : `${Math.floor(total / 60)} h ${total % 60} min`
}

export function arrivalText(plan: Plan): string {
  const { arrives } = totals(plan)
  if (!PAYS_OUT_ITSELF[plan.rail]) return `${usd(arrives)} arrives. ${leftover(plan)}`
  return `${usd(arrives)} arrives. ${RAILS[plan.rail].name} pays equal parts, so you send ${usd(plan.deposit)}.`
}

function leftover(plan: Plan): string {
  const { left } = totals(plan)
  const later = planSweep(left, plan.terms, 0) ? 'Withdraw it later.' : 'That is too little to withdraw after the fee.'
  return `${usd(left)} stays in ${RAILS[plan.rail].name} so the amounts don't match. ${later}`
}

const similarText = ({ similar }: Plan) => `${similar || 'no'} similar ${similar === 1 ? 'deposit' : 'deposits'} this week`
const comesOut = ({ chunks }: Plan) => (chunks.at(-1)!.atMs < HOUR ? 'within minutes' : 'the same day')

export function offerOf(plan: Plan, deposit: bigint) {
  const fee = PAYS_OUT_ITSELF[plan.rail] ? plan.terms.fee(deposit) : sum(plan.chunks.map((chunk) => grossFor(chunk.amount, plan.terms.fee) - chunk.amount))
  return { fee, crowd: plan.bits && `${PAYS_OUT_ITSELF[plan.rail] ? 'amounts match' : similarText(plan)}, ${totals(plan).word.toLowerCase()} privacy` }
}

export function totals(plan: Plan) {
  const arrives = sum(plan.chunks.map((chunk) => chunk.amount))
  const gross = sum(plan.chunks.map((chunk) => grossFor(chunk.amount, plan.terms.fee)))
  const weakest = Math.min(...plan.bits!)
  return { arrives, fee: gross - arrives, left: plan.deposit - gross, crowd: Math.round(2 ** weakest), word: SCORE_WORDS[level(weakest)] }
}

function privacyNote(plan: Plan): string {
  if (plan.sharedRpc) return PAYS_OUT_ITSELF[plan.rail] ? `${plan.sharedRpc} ${SUM_LINK}` : plan.sharedRpc
  if (PAYS_OUT_ITSELF[plan.rail]) return SUM_LINK
  return `There were ${similarText(plan)}. Yours comes out ${comesOut(plan)} and in the same token, so we count you as blending in with about ${totals(plan).crowd}. Amounts and timing can still narrow it down.`
}

export type Landing = { pool: Pick<Pool, 'depositFee'>; setup: bigint }

export function FundCosts({ plan, landing }: { plan: Plan; landing: Landing | undefined }) {
  const { arrives, fee, left } = totals(plan)
  const name = RAILS[plan.rail].name
  return (
    <dl className="kv costs">
      <div>
        <dt>You send from your wallet</dt>
        <dd>{usd(plan.deposit)}</dd>
      </div>
      <div>
        <dt>
          {name} fee, {plan.chunks.length === 1 ? '1 payment' : `${plan.chunks.length} payments`}
        </dt>
        <dd>−{usdUp(fee)}</dd>
      </div>
      {left > 0n && (
        <div>
          <dt>{planSweep(left, plan.terms, 0) ? `Held back in ${name}, withdraw after the last payment` : `Left in ${name}, too small to withdraw`}</dt>
          <dd>−{usd(left)}</dd>
        </div>
      )}
      <div>
        <dt>SOL your wallet pays {name}</dt>
        <dd>{RAIL_SOL[plan.rail]}</dd>
      </div>
      <div className="total">
        <dt>Arrives in your private account</dt>
        <dd>{usd(arrives)}</dd>
      </div>
      {landing && (
        <>
          <div>
            <dt>Pool deposit fee, when you move it in</dt>
            <dd>−{usdExact(landing.pool.depositFee)}</dd>
          </div>
          {landing.setup > 0n && (
            <div>
              <dt>First deposit only: rent for your pool account</dt>
              <dd>−{usdExact(landing.setup)}</dd>
            </div>
          )}
          <div className="total">
            <dt>Collateral to trade with, moved in at once</dt>
            <dd>{usd(depositCredit(arrives, landing.pool, landing.setup))}</dd>
          </div>
        </>
      )}
    </dl>
  )
}

type Props = { review: Plan; speed: PrivacyLevel; busy: boolean; ready: boolean; landing: Landing | undefined; onSend: () => void; onBack: () => void }

export function FundReview({ review, speed, busy, ready, landing, onSend, onBack }: Props) {
  const name = RAILS[review.rail].name
  return (
    <>
      <StepTitle>Check and send</StepTitle>
      <p>
        <strong>{`${totals(review).word} privacy.`}</strong>
        {` ${privacyNote(review)}`}
      </p>
      <FundCosts plan={review} landing={landing} />
      <p className="hint">
        {arrivalText(review)} {spacing(review.rail, speed)}.
      </p>
      <details>
        <summary>Details</summary>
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
        </dl>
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
              {!PAYS_OUT_ITSELF[review.rail] && (
                <tr>
                  <td colSpan={3}>All added up</td>
                  <td>{`blends in with ~${Math.round(2 ** review.bits![review.chunks.length]!)}`}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <p>{FUND_COPY[review.rail]} Your deposit itself is public and analytics firms label it as a privacy-pool deposit.</p>
        <ul>
          {checksFor(FUND_CHECKLISTS[review.rail], review.sharedRpc).map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </details>
      <div className="foot">
        <button className="wide hot" disabled={busy || !ready} onClick={onSend}>
          Sign and send {usd(review.deposit)}
        </button>
        <p>{FUND_APPROVALS[review.rail]}</p>
        <button className="link" disabled={busy} onClick={onBack}>
          Back
        </button>
      </div>
    </>
  )
}

export function FundCrowd({ plan, unread, sending, open, paying }: { plan: Plan | undefined; unread: boolean; sending: boolean; open: boolean; paying: boolean }) {
  if (open && !paying) return <Crowd others={0} payments={[]} title="Not done yet" text="The plan on this page says what happens next." />
  if (open) return <Crowd others={0} payments={[]} title="On its way" text="Each payment goes out on its own time. You can trade with what has landed." />
  if (!plan) return <Crowd others={0} payments={[]} title="?" text={unread ? "We can't count the crowd right now." : 'How many deposits looked like yours this week.'} />
  const { arrives, word } = totals(plan)
  const similar = plan.similar ?? 0
  if (plan.sharedRpc && !sending) return <Crowd others={0} payments={[]} title={word} text={privacyNote(plan)} />
  if (PAYS_OUT_ITSELF[plan.rail]) return <Crowd others={0} payments={[]} title="0" text={`${word} privacy. The amounts match your deposit, so there's no crowd to hide in.`} />
  if (!sending) return <Crowd others={similar} payments={[]} title={String(similar)} text={`similar ${similar === 1 ? 'deposit' : 'deposits'} this week. ${word} privacy: yours comes out ${comesOut(plan)}.`} />
  const payments = plan.chunks.map((chunk) => ({ label: `${usd(chunk.amount)}, ${minutes(chunk)}`, at: chunk.atMs }))
  return <Crowd others={0} payments={payments} title={usd(arrives)} text={`Arriving in ${payments.length === 1 ? '1 payment' : `${payments.length} payments`} through ${RAILS[plan.rail].name}.`} />
}
