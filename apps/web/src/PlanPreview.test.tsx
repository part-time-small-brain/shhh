import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { FUND_CHECKLISTS, SHARED_RPC } from './railCopy.ts'
import type { Plan } from './usePlans.ts'

vi.mock('./rails.ts', async () => ({ RAILS: (await import('@shhh/rails/meta')).RAIL_META }))
const { PlanPreview } = await import('./PlanPreview.tsx')

const FUND_RPC = 'Wallet and private account use different RPC providers: yes'
const plan = (sharedRpc?: string): Plan => ({
  id: 'p1',
  rail: 'privacy-cash',
  deposit: 100_000_000n,
  chunks: [{ amount: 50_000_000n, atMs: 600_000 }],
  terms: { minWithdrawal: 0n, fee: () => 0n },
  bits: [8],
  sharedRpc,
})
const render = (shown: Plan) => renderToStaticMarkup(<PlanPreview plan={shown} checklist={FUND_CHECKLISTS['privacy-cash']} />)

describe('PlanPreview', () => {
  it('scores red with the reason whatever the crowd bits, and drops the different-providers check, when one RPC provider serves both sides', () => {
    const html = render(plan(SHARED_RPC.fund))
    expect(html).toContain('<span class="badge red">red</span>')
    expect(html).toContain(`Privacy score: red. ${SHARED_RPC.fund}`)
    expect(html).not.toContain(FUND_RPC)
    expect(html).not.toContain('blends in with about')
  })

  it('keeps the crowd score and the folded different-providers check when the providers differ', () => {
    const html = render(plan())
    expect(html).toContain('<span class="badge green">green</span>')
    expect(html).toContain('blends in with about 256 comparable')
    expect(html).toContain(FUND_RPC)
    expect(html).not.toContain(SHARED_RPC.fund)
  })
})
