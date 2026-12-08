import { describe, expect, it } from 'vitest'
import { exitNote } from './railCopy.ts'

describe('exitNote', () => {
  it("never promises a relayer creates the fresh wallet's USDC account while a Cloak exit plan is open", () => {
    expect(exitNote('privacy-cash', [])).toBe('Creates its USDC account')
    expect(exitNote('privacy-cash', ['cloak'])).toBe('Needs a USDC account there')
    expect(exitNote('magicblock', [undefined, 'cloak'])).toBe('Needs a USDC account there')
    expect(exitNote('cloak', [])).toBe('Needs a USDC account there')
  })
})
