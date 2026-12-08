import { grossFor } from '@shhh/core'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { usePlans } from './usePlans.ts'

vi.mock('./config.ts', () => ({ ALIAS_RPC_URL: 'https://alias.example', SERVER_URL: 'https://server.example' }))
vi.mock('./rails.ts', async () => ({ RAILS: (await import('@shhh/rails/meta')).RAIL_META }))
const { exitPlan, PlanForm } = await import('./PlanForm.tsx')
const { FundCosts, privacyNote } = await import('./FundReview.tsx')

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
    expect(privacyNote(plan as never)).toBe('One provider sees both.')
  })

  it('leaves at most a few cents per payment in the service, never nothing, and still pays after a small fee rise', () => {
    const terms = (rent: bigint) => ({ minWithdrawal: 2n * USDC, fee: (gross: bigint) => (gross * 35n) / 10_000n + rent })
    for (const [level, amounts] of [['fast', [3n, 10n, 25n, 333n, 5_000n]], ['max', [40n, 60n, 1_000n]]] as const) {
      for (const dollars of amounts) {
        for (let i = 0; i < 20; i++) {
          const plan = exitPlan({ ...QUOTE, terms: terms(355_000n) }, dollars * USDC, level, undefined)
          if (typeof plan === 'string') throw new Error(`${level} ${dollars}: ${plan}`)
          const spent = (rent: bigint) => plan.chunks.reduce((total, { amount }) => total + grossFor(amount, terms(rent).fee), 0n)
          const left = dollars * USDC - spent(355_000n)
          expect(left).toBeGreaterThan(0n)
          expect(left).toBeLessThan(110_000n + BigInt(plan.chunks.length) * 36_000n)
          expect(spent(385_000n)).toBeLessThanOrEqual(dollars * USDC)
        }
      }
    }
  })

  it('says an amount is too small for a speed instead of throwing', () => {
    expect(exitPlan(QUOTE, USDC, 'max', undefined)).toBe('This amount is too small for this speed')
  })

  it('lists what leaving costs on top of the amount, and says so when the crowd cannot be counted', () => {
    const plan = exitPlan({ rail: 'privacy-cash', terms: QUOTE.terms, crowd: undefined }, 100n * USDC, 'fast', undefined)
    const html = renderToStaticMarkup(<FundCosts plan={plan as never} landing={undefined} extras={[{ label: 'SOL for network fees', cost: 500_000n }]} />)
    expect(html).toContain('SOL for network fees, on top</dt><dd>$0.50')
    expect(privacyNote(plan as never)).toBe("We can't count the crowd right now.")
  })
})
