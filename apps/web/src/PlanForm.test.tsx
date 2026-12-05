import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { FUND_CHECKLISTS } from './railCopy.ts'
import type { usePlans } from './usePlans.ts'

vi.mock('./rails.ts', () => ({ RAILS: {} }))
const { PlanForm } = await import('./PlanForm.tsx')

const idleFlow = { busy: false, ready: true, draft: undefined, clearDraft: () => {}, preview: () => {}, start: () => {} } as unknown as ReturnType<typeof usePlans>

describe('PlanForm', () => {
  it("locks the amount, levels and preview while the caller is busy, even when this form's own flow is idle", () => {
    const html = renderToStaticMarkup(
      <PlanForm flow={idleFlow} busy rail="privacy-cash" amount="10" onAmount={() => {}} level="balanced" onLevel={() => {}} checklists={FUND_CHECKLISTS} />,
    )
    expect(html.match(/<(input|button)[^>]*>/g)?.every((tag) => tag.includes('disabled'))).toBe(true)
  })
})
