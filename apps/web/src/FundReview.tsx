import { type Chunk, grossFor, planSweep, type PrivacyLevel } from '@shhh/core'
import { depositCredit, type Pool } from '@shhh/sdk'
import type { RailId } from '@shhh/rails'
import { Crowd } from './Crowd.tsx'
import { usd, usdExact, usdUp } from './format.ts'
import { PAYS_OUT_ITSELF } from './plans.ts'
import type { Plan } from './quote.ts'
import { FUND_APPROVALS, spacing } from './railCopy.ts'
import { RAILS } from './rails.ts'
import { StepTitle } from './StepTitle.tsx'

const RAIL_SOL: Partial<Record<RailId, string>> = {
  cloak: '~0.004 SOL rent',
  nimbus: '~0.003 SOL, first time',
  magicblock: '0.00453928 SOL',
}
const HOUR = 3_600_000
const CENT = 10_000n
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
  const later = planSweep(left, plan.terms, 0) ? 'Withdraw it later.' : 'Too little to withdraw.'
  return `${usd(left)} stays in ${RAILS[plan.rail].name} so the amounts don't match. ${later}`
}

const similarText = ({ similar }: Plan) => `${similar || 'no'} similar ${similar === 1 ? 'deposit' : 'deposits'} this week`
const comesOut = ({ chunks }: Plan) => (chunks.at(-1)!.atMs < HOUR ? 'within minutes' : 'the same day')

export const feeOf = (plan: Plan, deposit: bigint) =>
  PAYS_OUT_ITSELF[plan.rail] ? plan.terms.fee(deposit) : sum(plan.chunks.map((chunk) => grossFor(chunk.amount, plan.terms.fee) - chunk.amount))

export function totals(plan: Plan) {
  const arrives = sum(plan.chunks.map((chunk) => chunk.amount))
  const gross = sum(plan.chunks.map((chunk) => grossFor(chunk.amount, plan.terms.fee)))
  return { arrives, fee: gross - arrives, left: plan.deposit - gross, crowd: Math.round(2 ** Math.min(...(plan.bits ?? [0]))) }
}

function privacyNote(plan: Plan): string {
  if (plan.sharedRpc) return PAYS_OUT_ITSELF[plan.rail] ? `${plan.sharedRpc} ${SUM_LINK}` : plan.sharedRpc
  if (PAYS_OUT_ITSELF[plan.rail]) return SUM_LINK
  if (!plan.bits) return "We can't count the crowd right now."
  return `There were ${similarText(plan)}. Coming out ${comesOut(plan)}, you blend in with about ${totals(plan).crowd}. Amounts and timing can still give hints.`
}

export type Landing = { pool: Pick<Pool, 'depositFee'>; setup: bigint }

type Costs = { plan: Plan; landing: Landing | undefined; extras?: { label: string; cost: bigint }[] }

export function FundCosts({ plan, landing, extras }: Costs) {
  const { arrives, fee, left } = totals(plan)
  const name = RAILS[plan.rail].name
  const poolFees = (landing?.pool.depositFee ?? 0n) * BigInt(plan.chunks.length)
  return (
    <dl className="kv costs">
      <div>
        <dt>You send</dt>
        <dd>{usd(plan.deposit)}</dd>
      </div>
      <div>
        <dt>{name} fee</dt>
        <dd>−{usdUp(fee)}</dd>
      </div>
      {left >= CENT && (
        <div>
          <dt>Stays in {name}</dt>
          <dd>−{usd(left)}</dd>
        </div>
      )}
      {!extras && RAIL_SOL[plan.rail] && (
        <div>
          <dt>SOL for {name}</dt>
          <dd>{RAIL_SOL[plan.rail]}</dd>
        </div>
      )}
      {extras?.map(({ label, cost }) => (
        <div key={label}>
          <dt>{label}, on top</dt>
          <dd>{usdExact(cost)}</dd>
        </div>
      ))}
      <div className="total">
        <dt>Arrives</dt>
        <dd>{usd(arrives)}</dd>
      </div>
      {landing && (
        <>
          <div>
            <dt>Pool deposit fee</dt>
            <dd>−{usdExact(poolFees)}</dd>
          </div>
          {landing.setup > 0n && (
            <div>
              <dt>Account rent</dt>
              <dd>−{usdExact(landing.setup)}</dd>
            </div>
          )}
          <div className="total">
            <dt>To trade with</dt>
            <dd>{usd(depositCredit(arrives, { depositFee: poolFees }, landing.setup))}</dd>
          </div>
        </>
      )}
    </dl>
  )
}

type Props = { review: Plan; speed: PrivacyLevel; busy: boolean; ready: boolean; landing: Landing | undefined; onSend: () => void; onBack: () => void }

export function FundReview({ review, speed, busy, ready, landing, onSend, onBack }: Props) {
  return (
    <>
      <StepTitle>Check and send</StepTitle>
      <p>{privacyNote(review)}</p>
      <FundCosts plan={review} landing={landing} />
      <p className="hint">
        {arrivalText(review)} {spacing(review.rail, speed)}.
      </p>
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
  if (open && !paying) return <Crowd others={0} payments={[]} title="Not done yet" text="See the plan on this page." />
  if (open) return <Crowd others={0} payments={[]} title="On its way" text="What has landed is ready to use." />
  if (!plan) return <Crowd others={0} payments={[]} title="?" text={unread ? "We can't count the crowd right now." : 'Similar deposits this week.'} />
  const { arrives } = totals(plan)
  const similar = plan.similar ?? 0
  if (plan.sharedRpc && !sending) return <Crowd others={0} payments={[]} title="0" text={privacyNote(plan)} />
  if (PAYS_OUT_ITSELF[plan.rail]) return <Crowd others={0} payments={[]} title="0" text="The amounts match your deposit." />
  if (!sending) return <Crowd others={similar} payments={[]} title={String(similar)} text={`similar ${similar === 1 ? 'deposit' : 'deposits'} this week. Yours comes out ${comesOut(plan)}.`} />
  const payments = plan.chunks.map((chunk) => ({ label: `${usd(chunk.amount)}, ${minutes(chunk)}`, at: chunk.atMs }))
  return <Crowd others={0} payments={payments} title={usd(arrives)} text={`Arriving in ${payments.length === 1 ? '1 payment' : `${payments.length} payments`} through ${RAILS[plan.rail].name}.`} />
}
