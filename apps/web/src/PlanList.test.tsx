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

function render(ops: Op[], sharedRpc: string | undefined) {
  const flow = { busy: false, idle: false, format: String, sharedRpc, plans: [{ id: 'p1', ops, rail: 'privacy-cash', next: nextStep(ops, 0) }] }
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
})
