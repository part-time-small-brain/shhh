import { PAYS_OUT_ITSELF } from './plans.ts'
import { RAILS } from './rails.ts'
import type { usePlans } from './usePlans.ts'

export function PlanList({
  flow,
  from,
  to,
  keyOwner,
  needs,
  sweep = true,
  holdDeposits = false,
}: {
  flow: ReturnType<typeof usePlans>
  from: string
  to: string
  keyOwner: string
  needs?: string | undefined
  sweep?: boolean
  holdDeposits?: boolean
}) {
  const { busy, format } = flow
  return flow.plans.map(({ id, ops, rail, next }) => {
    const depositOp = ops.find((op) => op.action.kind === 'deposit')
    const name = rail ? RAILS[rail].name : 'the rail'
    const paysOutItself = rail !== undefined && PAYS_OUT_ITSELF[rail]
    return (
      <div key={id} className="plan">
        <div className="table-scroll">
          <table>
            <tbody>
              {ops.map((op) => (
                <tr key={op.id}>
                  <td>{op.action.kind === 'deposit' ? `Deposit from ${from}` : `To ${to}`}</td>
                  <td>{format(op.action.amount)}</td>
                  <td className="end">{op.state}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {paysOutItself ? (
          <p className="status">
            {name} plan <code>{id}</code>: {name} pays out by itself, this browser only checks that it arrived.
          </p>
        ) : (
          <p className="status">
            {name} plan <code>{id}</code>: back this up. This browser keeps the plan id and the key to its funds in {name}{' '}
            comes from {keyOwner}'s signature over it; both are needed.
          </p>
        )}
        {needs && next.kind !== 'settle' && <p>{needs}</p>}
        {flow.sharedRpc && (next.kind === 'deposit' || next.kind === 'withdraw') && <p className="warn">{flow.sharedRpc}</p>}
        {next.kind === 'deposit' && depositOp && (
          <>
            <button disabled={busy || needs !== undefined || holdDeposits} onClick={() => flow.depositAgain(id, depositOp.action.amount)}>
              Deposit again
            </button>
            {next.discardable && (
              <button className="secondary" disabled={busy} onClick={() => flow.discard(ops)}>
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
              {finishedText(name, next.refused.map((op) => format(op.action.amount)).join(', '), paysOutItself, from, to)}
            </p>
            {(sweep || !ops.some((op) => op.action.kind === 'withdraw' && op.state === 'done')) && flow.idle && (
              <>
                {flow.sharedRpc && !paysOutItself && <p className="warn">{flow.sharedRpc}</p>}
                <button disabled={busy || needs !== undefined} onClick={() => flow.sweep(id, ops)}>
                  {paysOutItself ? 'Clear plan' : sweep ? "Withdraw what's left" : 'Try again'}
                </button>
              </>
            )}
          </>
        )}
      </div>
    )
  })
}

function finishedText(name: string, refused: string, paysOutItself: boolean, from: string, to: string): string {
  if (paysOutItself) {
    if (!refused) return 'Plan finished. Everything arrived.'
    return `${name} had not paid ${refused} in full a day after its window ended: it may have halted the transfer after screening, or refunded ${from}, so check it. Whatever it pays later still reaches ${to}, and a later ${name} plan may count it as its own.`
  }
  return `${refused ? `${name} refused ${refused}: that money is still in ${name} under this plan.` : 'Plan finished.'} What's left stays in ${name} under this plan.`
}
