import { grossFor, level } from '@shhh/core'
import { usd } from './format.ts'
import { RPC_CHECKS } from './railCopy.ts'
import { RAILS } from './rails.ts'
import type { Plan } from './usePlans.ts'

const PASSED_CHECK = /: yes$/

const bitsAt = (plan: Plan, i: number) => (plan.sharedRpc ? 0 : (plan.bits?.[i] ?? 0))
const weakestBits = (plan: Plan) => (plan.sharedRpc ? 0 : Math.min(...(plan.bits ?? [0])))

export const planLevel = (plan: Plan) => level(weakestBits(plan))

export function PlanPreview({ plan, checklist }: { plan: Plan; checklist: string[] }) {
  const gross = (amount: bigint) => grossFor(amount, plan.terms.fee)
  const weakest = weakestBits(plan)
  const tone = level(weakest)
  const name = RAILS[plan.rail].name
  const checks = plan.sharedRpc ? checklist.filter((item) => !RPC_CHECKS.includes(item)) : checklist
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
            Privacy score: {tone}, your weakest withdrawal blends in with about {Math.round(2 ** weakest)} comparable{' '}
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
                <td className={level(bitsAt(plan, i))}>~{Math.round(2 ** bitsAt(plan, i))} deposits</td>
              </tr>
            ))}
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
