import { describe, expect, it } from 'vitest'
import { exitNote } from './railCopy.ts'

describe('exitNote', () => {
  it("never promises a relayer creates the fresh wallet's USDC account while a Cloak exit plan is open", () => {
    expect(exitNote('privacy-cash', [])).toBe("Creates the fresh wallet's USDC account")
    expect(exitNote('privacy-cash', ['cloak'])).toBe('Fresh wallet needs a USDC account')
    expect(exitNote('magicblock', [undefined, 'cloak'])).toBe('Fresh wallet needs a USDC account')
    expect(exitNote('cloak', [])).toBe('Fresh wallet needs a USDC account')
  })
})
