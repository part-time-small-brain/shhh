import { grossFor } from '@shhh/core'
import { usd } from './format.ts'
import { EXIT_FACTS } from './railCopy.ts'
import { RAILS } from './rails.ts'
import type { Plan } from './quote.ts'

export function PlanPreview({ plan }: { plan: Plan }) {
  const gross = (amount: bigint) => grossFor(amount, plan.terms.fee)
  const weakest = Math.min(...(plan.bits ?? [0]))
  const name = RAILS[plan.rail].name
  return (
    <div className="preview">
      {plan.sharedRpc ? (
        <p>{plan.sharedRpc}</p>
      ) : (
        <p>
          You blend in with about {Math.round(2 ** weakest)} {name} deposits from the last 7 days.
        </p>
      )}
      <ul className="checklist shown">
        {EXIT_FACTS[plan.rail].map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>Arrives</th>
              <th>Amount</th>
              <th>Fee</th>
              <th>Blends in with</th>
            </tr>
          </thead>
          <tbody>
            {plan.chunks.map((chunk, i) => (
              <tr key={i}>
                <td>after {Math.round(chunk.atMs / 60_000)} min</td>
                <td>{usd(chunk.amount)}</td>
                <td>{usd(gross(chunk.amount) - chunk.amount)}</td>
                <td>~{Math.round(2 ** (plan.bits?.[i] ?? 0))} deposits</td>
              </tr>
            ))}
            {plan.bits && plan.bits.length > plan.chunks.length && (
              <tr>
                <td colSpan={3}>All added up</td>
                <td>~{Math.round(2 ** plan.bits[plan.chunks.length]!)} deposits</td>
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
          <dt>Fees</dt>
          <dd>{usd(plan.chunks.reduce((sum, chunk) => sum + gross(chunk.amount) - chunk.amount, 0n))}</dd>
        </div>
        <div>
          <dt>Stays in {name}</dt>
          <dd>{usd(plan.deposit - plan.chunks.reduce((sum, chunk) => sum + gross(chunk.amount), 0n))}</dd>
        </div>
      </dl>
      <p>Amounts and timing can still give hints.</p>
    </div>
  )
}
