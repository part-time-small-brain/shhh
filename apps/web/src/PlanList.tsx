import type { usePlans } from './usePlans.ts'

export function PlanList({
  flow,
  from,
  to,
  keyOwner,
  needs,
  sweep = true,
}: {
  flow: ReturnType<typeof usePlans>
  from: string
  to: string
  keyOwner: string
  needs?: string | undefined
  sweep?: boolean
}) {
  const { busy, format } = flow
  return flow.plans.map(({ id, ops, next }) => {
    const depositOp = ops.find((op) => op.action.kind === 'deposit')
    return (
      <div key={id}>
        <table>
          <tbody>
            {ops.map((op) => (
              <tr key={op.id}>
                <td>{op.action.kind === 'deposit' ? `Deposit from ${from}` : `To ${to}`}</td>
                <td>{format(op.action.amount)}</td>
                <td>{op.state}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="status">
          Plan <code>{id}</code>: back this up. This browser keeps the plan id and the key to its funds in Privacy Cash
          comes from {keyOwner}'s signature over it; both are needed.
        </p>
        {needs && next.kind !== 'settle' && <p>{needs}</p>}
        {next.kind === 'deposit' && depositOp && (
          <>
            <button disabled={busy || needs !== undefined} onClick={() => flow.depositAgain(id, depositOp.action.amount)}>
              Deposit again
            </button>
            {next.discardable && (
              <button disabled={busy} onClick={() => flow.discard(ops)}>
                Discard plan
              </button>
            )}
          </>
        )}
        {next.kind === 'settle' && (
          <button disabled={busy} onClick={() => flow.settle(id, ops)}>
            Check what happened
          </button>
        )}
        {next.kind === 'withdraw' && (
          <button disabled={busy || needs !== undefined} onClick={() => flow.resume(id)}>
            Continue
          </button>
        )}
        {next.kind === 'finished' && (
          <>
            <p className={next.refused.length > 0 ? 'warn' : ''}>
              {next.refused.length > 0
                ? `Privacy Cash refused ${next.refused.map((op) => format(op.action.amount)).join(', ')}: that money is still in Privacy Cash under this plan.`
                : 'Plan finished.'}{' '}
              What's left stays in Privacy Cash under this plan.
            </p>
            {sweep && flow.idle && (
              <button disabled={busy || needs !== undefined} onClick={() => flow.sweep(id, ops)}>
                Withdraw what's left
              </button>
            )}
          </>
        )}
      </div>
    )
  })
}
