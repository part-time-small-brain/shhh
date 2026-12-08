import { useEffect, useState } from 'react'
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
  type Listed = (typeof flow.plans)[number]
  const settled = ({ ops, rail, next, stuck }: Listed) =>
    next.kind === 'finished' &&
    ((sweep && stuck !== undefined) ||
      (rail !== undefined && PAYS_OUT_ITSELF[rail] && next.refused.length === 0) ||
      (!sweep && ops.some((op) => op.action.kind === 'withdraw' && op.state === 'done')))
  const past = flow.plans.filter(settled)

  const plan = ({ id, ops, rail, next, stuck }: Listed) => {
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
            {name} plan <PlanId id={id} />: pays out by itself.
          </p>
        ) : (
          <p className="status">
            {name} plan <PlanId id={id} />: back this up. Getting the money out needs this id and {keyOwner}.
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
              {sweep && stuck !== undefined
                ? `Plan finished. ${format(stuck)} stays in ${name}, too little to withdraw after its fee. That gap keeps what arrived from matching what you sent.`
                : finishedText(name, next.refused.map((op) => format(op.action.amount)).join(', '), paysOutItself, from, to)}
            </p>
            {sweep && stuck !== undefined && flow.idle && (
              <button className="secondary" disabled={busy} onClick={() => flow.discard(ops)}>
                Clear plan
              </button>
            )}
            {!(sweep && stuck !== undefined) && (sweep || !ops.some((op) => op.action.kind === 'withdraw' && op.state === 'done')) && flow.idle && (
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
  }

  return (
    <>
      {flow.plans.filter((listed) => !settled(listed)).map(plan)}
      {past.length > 0 && (
        <details className="history">
          <summary>Past plans ({past.length})</summary>
          {past.map(plan)}
        </details>
      )}
    </>
  )
}

function finishedText(name: string, refused: string, paysOutItself: boolean, from: string, to: string): string {
  if (paysOutItself) {
    if (!refused) return 'Plan finished. Everything arrived.'
    return `${name} hasn't fully paid ${refused}, a day late. It may have stopped the transfer or refunded ${from}: check there. A late payment still reaches ${to}, and a later ${name} plan may count it as its own.`
  }
  return `${refused ? `${name} refused ${refused}.` : 'Plan finished.'} What's left is still in ${name} under this plan.`
}

const COPIED_MS = 1_500

function PlanId({ id }: { id: string }) {
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), COPIED_MS)
    return () => clearTimeout(timer)
  }, [copied])

  return (
    <button type="button" className="link" title="Copy" onClick={() => void navigator.clipboard.writeText(id).then(() => setCopied(true), () => {})}>
      <code>{copied ? 'Copied' : id}</code>
    </button>
  )
}
