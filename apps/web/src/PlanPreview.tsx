import { grossFor, level } from '@shhh/core'
import { usd } from './format.ts'
import { checksFor } from './railCopy.ts'
import { RAILS } from './rails.ts'
import type { Plan } from './quote.ts'

const PASSED_CHECK = /: yes$/

const weakestBits = (plan: Plan) => Math.min(...(plan.bits ?? [0]))

export const planLevel = (plan: Plan) => level(weakestBits(plan))

export function PlanPreview({ plan, checklist }: { plan: Plan; checklist: string[] }) {
  const gross = (amount: bigint) => grossFor(amount, plan.terms.fee)
  const weakest = weakestBits(plan)
  const tone = level(weakest)
  const name = RAILS[plan.rail].name
  const checks = checksFor(checklist, plan.sharedRpc)
  const shown = checks.filter((item) => !PASSED_CHECK.test(item))
  const folded = checks.filter((item) => PASSED_CHECK.test(item))
  return (
    <div className="preview">
      <div className={`score ${tone}`}>
        <span className={`badge ${tone}`}>{tone}</span>
        {plan.sharedRpc ? (
          <p>Privacy score: {tone}. {plan.sharedRpc}</p>
        ) : (
          <p>
            Privacy score: {tone}, your withdrawals, each and added up, blend in with about {Math.round(2 ** weakest)} comparable{' '}
            {name} USDC deposits from the last 7 days, after penalties for short waits and using the same token in and out.
          </p>
        )}
      </div>
      <ul className="checklist shown">
        {shown.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>Arrives</th>
              <th>Amount</th>
              <th>Rail fee</th>
              <th>Blends in with</th>
            </tr>
          </thead>
          <tbody>
            {plan.chunks.map((chunk, i) => (
              <tr key={i}>
                <td>after {Math.round(chunk.atMs / 60_000)} min</td>
                <td>{usd(chunk.amount)}</td>
                <td>{usd(gross(chunk.amount) - chunk.amount)}</td>
                <td className={level(plan.bits?.[i] ?? 0)}>~{Math.round(2 ** (plan.bits?.[i] ?? 0))} deposits</td>
              </tr>
            ))}
            {plan.bits && plan.bits.length > plan.chunks.length && (
              <tr>
                <td colSpan={3}>All added up</td>
                <td className={level(plan.bits[plan.chunks.length]!)}>~{Math.round(2 ** plan.bits[plan.chunks.length]!)} deposits</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <dl className="stats">
        <div>
          <dt>Arrives</dt>
          <dd>{usd(plan.chunks.reduce((sum, chunk) => sum + chunk.amount, 0n))}</dd>
        </div>
        <div>
          <dt>Rail fees</dt>
          <dd>{usd(plan.chunks.reduce((sum, chunk) => sum + gross(chunk.amount) - chunk.amount, 0n))}</dd>
        </div>
        <div>
          <dt>Left in {name} under this plan</dt>
          <dd>{usd(plan.deposit - plan.chunks.reduce((sum, chunk) => sum + gross(chunk.amount), 0n))}</dd>
        </div>
      </dl>
      <p>Same token in and out, and amounts plus timing can still narrow who you are in a small crowd.</p>
      {folded.length > 0 && (
        <details>
          <summary>Operator checklist: {folded.length} more</summary>
          <ul className="checklist">
            {folded.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}
