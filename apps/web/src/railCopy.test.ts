import { describe, expect, it } from 'vitest'
import { checksFor, EXIT_CHECKLISTS, exitNote, FUND_CHECKLISTS } from './railCopy.ts'

describe('exitNote', () => {
  it("never promises a relayer creates the fresh wallet's USDC account while a Cloak exit plan is open", () => {
    expect(exitNote('privacy-cash', [])).toBe("Creates the fresh wallet's USDC account")
    expect(exitNote('privacy-cash', ['cloak'])).toBe('Fresh wallet needs a USDC account')
    expect(exitNote('magicblock', [undefined, 'cloak'])).toBe('Fresh wallet needs a USDC account')
    expect(exitNote('cloak', [])).toBe('Fresh wallet needs a USDC account')
  })
})

describe('checksFor', () => {
  it('drops every claim of separate RPC providers when one provider is shared, and keeps every check otherwise', () => {
    for (const checklist of [...Object.values(FUND_CHECKLISTS), ...Object.values(EXIT_CHECKLISTS)]) {
      expect(checklist.some((item) => /\bRPC\b/.test(item))).toBe(true)
      expect(checksFor(checklist, 'one provider').filter((item) => /\bRPC\b/.test(item))).toEqual([])
      expect(checksFor(checklist, 'one provider')).toHaveLength(checklist.length - 1)
      expect(checksFor(checklist, undefined)).toEqual(checklist)
    }
  })
})
