import { describe, expect, it } from 'vitest'
import { exitNote, gasScore } from './railCopy.ts'

describe('exitNote', () => {
  it("never promises a relayer creates the fresh wallet's USDC account while a Cloak exit plan is open", () => {
    expect(exitNote('privacy-cash', [])).toBe("Creates the fresh wallet's USDC account")
    expect(exitNote('privacy-cash', ['cloak'])).toBe('Fresh wallet needs a USDC account')
    expect(exitNote('magicblock', [undefined, 'cloak'])).toBe('Fresh wallet needs a USDC account')
    expect(exitNote('cloak', [])).toBe('Fresh wallet needs a USDC account')
  })
})

describe('gasScore', () => {
  it('scores the SOL step red with the reason when one provider serves both sides, and never claims a measured score otherwise', () => {
    expect(gasScore('One provider sees both.')).toBe('One provider sees both.')
    expect(gasScore(undefined)).toContain('match the two by timing')
  })
})
