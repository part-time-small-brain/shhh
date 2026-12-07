import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { FUND_CHECKLISTS } from './railCopy.ts'
import type { Plan } from './quote.ts'

vi.mock('./config.ts', () => ({ SERVER_URL: 'https://server.example' }))
vi.mock('./rails.ts', async () => ({ RAILS: (await import('@shhh/rails/meta')).RAIL_META }))
const { PlanPreview } = await import('./PlanPreview.tsx')
const { quotedPlan } = await import('./quote.ts')

const FUND_RPC = 'Wallet and private account use different RPC providers: yes'
const SHARED = 'One provider sees both.'
const CROWD = { windowMs: 7 * 86_400_000, deposits: Array.from({ length: 4096 }, () => ({ amount: 500_000_000n, at: Date.now() - 86_400_000 })) }
const plan = (sharedRpc?: string) =>
  quotedPlan({ rail: 'privacy-cash', terms: { minWithdrawal: 0n, fee: () => 0n }, crowd: CROWD }, 100_000_000n, [{ amount: 50_000_000n, atMs: 600_000 }], sharedRpc)
const render = (shown: Plan) => renderToStaticMarkup(<PlanPreview plan={shown} checklist={FUND_CHECKLISTS['privacy-cash']} />)

describe('PlanPreview', () => {
  it('scores red with the reason whatever the crowd bits, and drops the different-providers check, when one RPC provider serves both sides', () => {
    const html = render(plan(SHARED))
    expect(html).toContain('<span class="badge red">red</span>')
    expect(html).toContain(`Privacy score: red. ${SHARED}`)
    expect(html).not.toContain(FUND_RPC)
    expect(html).not.toContain('blends in with about')
  })

  it('keeps the crowd score and the folded different-providers check when the providers differ', () => {
    const html = render(plan())
    expect(html).toContain('<span class="badge green">green</span>')
    expect(html).toContain('blends in with about 128 comparable')
    expect(html).toContain(FUND_RPC)
    expect(html).not.toContain(SHARED)
  })
})
