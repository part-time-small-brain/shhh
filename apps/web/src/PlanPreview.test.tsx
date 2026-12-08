import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { Plan } from './quote.ts'

vi.mock('./config.ts', () => ({ SERVER_URL: 'https://server.example' }))
vi.mock('./rails.ts', async () => ({ RAILS: (await import('@shhh/rails/meta')).RAIL_META }))
const { PlanPreview } = await import('./PlanPreview.tsx')
const { quotedPlan } = await import('./quote.ts')

const SHARED = 'One provider sees both.'
const CROWD = { windowMs: 7 * 86_400_000, deposits: Array.from({ length: 4096 }, () => ({ amount: 100_000_000n, at: Date.now() - 86_400_000 })) }
const plan = (sharedRpc?: string) =>
  quotedPlan({ rail: 'privacy-cash', terms: { minWithdrawal: 0n, fee: () => 0n }, crowd: CROWD }, 100_000_000n, [{ amount: 99_500_000n, atMs: 600_000 }], sharedRpc)
const render = (shown: Plan) => renderToStaticMarkup(<PlanPreview plan={shown} />)

describe('PlanPreview', () => {
  it('gives the reason instead of a crowd size when one RPC provider serves both sides', () => {
    const html = render(plan(SHARED))
    expect(html).toContain(`<p>${SHARED}</p>`)
    expect(html).not.toContain('blend in with about')
  })

  it('keeps the crowd score when the providers differ', () => {
    const html = render(plan())
    expect(html).toContain('blend in with about 128 Privacy Cash deposits')
    expect(html).not.toContain(SHARED)
  })
})
