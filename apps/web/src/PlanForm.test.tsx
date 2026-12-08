import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { usePlans } from './usePlans.ts'

vi.mock('./config.ts', () => ({ ALIAS_RPC_URL: 'https://alias.example', SERVER_URL: 'https://server.example' }))
vi.mock('./rails.ts', async () => ({ RAILS: (await import('@shhh/rails/meta')).RAIL_META }))
const { exitPlan, PlanForm } = await import('./PlanForm.tsx')
const { PlanPreview } = await import('./PlanPreview.tsx')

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

  it('shows the private account balance but no Max: exits never offer one', () => {
    const html = render(false)
    expect(html).toContain('Balance $9.11')
    expect(html).not.toContain('Max')
  })

  it('never offers to send before a quote turns the amount into a plan', () => {
    expect(render(false)).toMatch(/<button[^>]*disabled[^>]*>Send/)
  })

  it("tells an exit plan when the exit RPC shares a provider, so the preview gives that reason instead of a crowd size", () => {
    const plan = exitPlan(QUOTE, 100n * USDC, 'fast', 'One provider sees both.')
    expect(typeof plan === 'object' && plan.sharedRpc).toBe('One provider sees both.')
    expect(renderToStaticMarkup(<PlanPreview plan={plan as never} />)).toContain('<p>One provider sees both.</p>')
  })

  it('says an amount is too small for a speed instead of throwing', () => {
    expect(exitPlan(QUOTE, USDC, 'max', undefined)).toBe('This amount is too small for this speed')
  })
})
