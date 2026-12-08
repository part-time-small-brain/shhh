import type { Op } from '@shhh/rails'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { nextStep } from './plans.ts'
import type { usePlans } from './usePlans.ts'

vi.mock('./rails.ts', async () => ({ RAILS: (await import('@shhh/rails/meta')).RAIL_META }))
const { PlanList } = await import('./PlanList.tsx')

const REASON = 'One RPC provider can link both sides'
const deposit = (state: Op['state']): Op => ({ id: 'p1:deposit', atMs: 0, action: { kind: 'deposit', amount: 10n, plan: 'p1', rail: 'privacy-cash', ownerHash: 'h' }, state, doneAt: 0 })
const withdrawal: Op = { id: 'p1:withdraw-0', atMs: 60_000, action: { kind: 'withdraw', amount: 5n }, state: 'planned' }

function render(ops: Op[], sharedRpc: string | undefined, idle = false, stuck?: bigint) {
  const flow = { busy: false, idle, format: String, sharedRpc, plans: [{ id: 'p1', ops, rail: 'privacy-cash', next: nextStep(ops, 0), stuck }] }
  return renderToStaticMarkup(<PlanList flow={flow as unknown as ReturnType<typeof usePlans>} from="your wallet" to="your private account" keyOwner="your wallet" />)
}

describe('PlanList', () => {
  it.each([
    ['Deposit again', [deposit('planned'), withdrawal]],
    ['Continue', [deposit('done'), withdrawal]],
  ])('warns before %s that one RPC provider serves both sides', (button, ops) => {
    const html = render(ops, REASON)
    expect(html).toContain(button)
    expect(html.indexOf(`<p class="warn">${REASON}</p>`)).toBeGreaterThan(-1)
    expect(html.indexOf(REASON)).toBeLessThan(html.indexOf(button))
    expect(render(ops, undefined)).not.toContain(REASON)
  })

  it("warns before Withdraw what's left that one RPC provider serves both sides", () => {
    const ops = [deposit('done'), { ...withdrawal, state: 'done' as const }]
    const html = render(ops, REASON, true)
    expect(html).toContain('Withdraw what&#x27;s left')
    expect(html.indexOf(REASON)).toBeGreaterThan(-1)
    expect(html.indexOf(REASON)).toBeLessThan(html.indexOf('Withdraw what'))
    expect(render(ops, undefined, true)).not.toContain(REASON)
  })

  it("offers to clear a finished plan instead of a withdrawal the rail can't pay out, and says why the rest stays", () => {
    const ops = [deposit('done'), { ...withdrawal, state: 'done' as const }]
    const html = render(ops, undefined, true, 49n)
    expect(html).toContain('49 stays in Privacy Cash, too little to withdraw after its fee')
    expect(html).toContain('Clear plan')
    expect(html).not.toContain('Withdraw what')
  })

  it('shows the plan id as a button that copies it', () => {
    expect(render([deposit('done'), withdrawal], undefined)).toMatch(/<button[^>]*title="Copy"[^>]*><code>p1<\/code><\/button>/)
  })
})
