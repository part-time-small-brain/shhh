import { describe, expect, it } from 'vitest'
import { bps, usdcAtoms } from './send.ts'

describe('parsing', () => {
  it('converts USDC to atoms exactly and refuses anything ambiguous', () => {
    expect(usdcAtoms('12.5')).toBe(12_500_000n)
    expect(usdcAtoms('0.000001')).toBe(1n)
    expect(usdcAtoms('500')).toBe(500_000_000n)
    for (const bad of ['1.0000001', '-1', '1e3', '', '1,5', '.5']) expect(() => usdcAtoms(bad)).toThrow()
  })

  it('refuses a fee that would silently encode as 0', () => {
    expect(bps('10')).toBe(10)
    for (const bad of ['abc', '', '5.5', '-1', '1e1']) expect(() => bps(bad)).toThrow()
  })
})
