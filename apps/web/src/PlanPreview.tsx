import { grossFor, level } from '@nameless/core'
import { usd } from './format.ts'
import { RAILS } from './rails.ts'
import type { Plan } from './usePlans.ts'

export function PlanPreview({ plan, checklist }: { plan: Plan; checklist: string[] }) {
  const gross = (amount: bigint) => grossFor(amount, plan.terms.fee)
  const weakest = Math.min(...(plan.bits ?? [0]))
  const name = RAILS[plan.rail].name
  return (
    <>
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
        </tbody>
      </table>
      <p>
        Arrives: {usd(plan.chunks.reduce((sum, chunk) => sum + chunk.amount, 0n))}. Rail fees:{' '}
        {usd(plan.chunks.reduce((sum, chunk) => sum + gross(chunk.amount) - chunk.amount, 0n))}. Left in {name} under this
        plan: {usd(plan.deposit - plan.chunks.reduce((sum, chunk) => sum + gross(chunk.amount), 0n))}. Same token in and
        out, and amounts plus timing can still narrow who you are in a small crowd.
      </p>
      <p className={level(weakest)}>
        Privacy score: {level(weakest)}, your weakest withdrawal blends in with about {Math.round(2 ** weakest)} comparable{' '}
        {name} USDC deposits from the last 7 days, after penalties for short waits and using the same token in and out.
      </p>
      <ul className="checklist">
        {checklist.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </>
  )
}
