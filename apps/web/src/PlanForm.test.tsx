import { grossFor } from '@shhh/core'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { usePlans } from './usePlans.ts'

vi.mock('./config.ts', () => ({ ALIAS_RPC_URL: 'https://alias.example', SERVER_URL: 'https://server.example' }))
vi.mock('./rails.ts', async () => ({ RAILS: (await import('@shhh/rails/meta')).RAIL_META }))
const { exitPlan, PlanForm } = await import('./PlanForm.tsx')
const { FundCosts } = await import('./FundReview.tsx')

const USDC = 1_000_000n
const QUOTE = { rail: 'privacy-cash' as const, terms: { minWithdrawal: USDC, fee: (gross: bigint) => gross / 1_000n }, crowd: { windowMs: 1, deposits: [] } }

const idleFlow = { busy: false, ready: true, sharedRpc: undefined, start: async () => {} } as unknown as ReturnType<typeof usePlans>

function render(busy: boolean) {
  return renderToStaticMarkup(
    <PlanForm
      name="trading"
      flow={idleFlow}
      busy={busy}
      offered={['privacy-cash', 'cloak']}
      rail="privacy-cash"
      onRail={() => {}}
      note={() => "Creates the fresh wallet's USDC account"}
      amount="10"
      onAmount={() => {}}
      level="max"
      onLevel={() => {}}
      held={9_110_000n}
      recipient={{} as never}
      canStart
      extras={() => []}
      onPlan={() => {}}
    />,
  )
}

describe('PlanForm', () => {
  it("locks the amount, speeds and send while the caller is busy, even when this form's own flow is idle", () => {
    const html = render(true)
    expect(html).toMatch(/<input[^>]*id="exit-amount-trading"[^>]*disabled/)
    expect(html).toMatch(/<fieldset disabled/)
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Send/)
  })

  it('shows the balance with a Max button', () => {
    const html = render(false)
    expect(html).toContain('Balance $9.11')
    expect(html).toContain('Max')
  })

  it('never offers to send before a quote turns the amount into a plan', () => {
    expect(render(false)).toMatch(/<button[^>]*disabled[^>]*>Send/)
  })

  it("tells an exit plan when the exit RPC shares a provider, so the form can say so", () => {
    const plan = exitPlan(QUOTE, 100n * USDC, 'fast', 'One provider sees both.')
    expect(typeof plan === 'object' && plan.sharedRpc).toBe('One provider sees both.')
  })

  it('leaves nothing in the service', () => {
    const terms = { minWithdrawal: 2n * USDC, fee: (gross: bigint) => (gross * 35n) / 10_000n + 355_123n }
    for (const [level, amounts] of [['fast', [3n, 10n, 333n, 5_000n]], ['max', [40n, 60n, 1_000n]]] as const) {
      for (const dollars of amounts) {
        const plan = exitPlan({ ...QUOTE, terms }, dollars * USDC, level, undefined)
        if (typeof plan === 'string') throw new Error(`${level} ${dollars}: ${plan}`)
        // rounding the fee down can leave one millionth of a dollar
        const left = dollars * USDC - plan.chunks.reduce((total, { amount }) => total + grossFor(amount, terms.fee), 0n)
        expect([0n, 1n], `${level} ${dollars}`).toContain(left)
      }
    }
  })

  it('says an amount is too small for a speed instead of throwing', () => {
    expect(exitPlan(QUOTE, USDC, 'max', undefined)).toBe('This amount is too small for this speed')
  })

  it('lists what leaving costs on top of the amount', () => {
    const plan = exitPlan({ rail: 'privacy-cash', terms: QUOTE.terms, crowd: undefined }, 100n * USDC, 'fast', undefined)
    const html = renderToStaticMarkup(<FundCosts plan={plan as never} landing={undefined} extras={[{ label: 'SOL for network fees', cost: 500_000n }]} />)
    expect(html).toContain('SOL for network fees, on top</dt><dd>$0.50')
  })
})
