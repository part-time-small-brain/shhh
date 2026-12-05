import { describe, expect, it } from 'vitest'
import { parseAmount, price, size, usd } from './format.ts'

describe('money display', () => {
  it('never shows more than the account holds', () => {
    expect(usd(19_769_999n)).toBe('$19.76')
    expect(usd(9_999n)).toBe('$0.00')
    expect(usd(-1_239_999n)).toBe('-$1.23')
  })

  it('parses exact amounts and refuses anything it would have to round', () => {
    expect(parseAmount('19.76', 6)).toBe(19_760_000n)
    expect(parseAmount(' 0.1 ', 2)).toBe(10n)
    expect(parseAmount('5', 4)).toBe(50_000n)
    for (const bad of ['0.001', '1e3', '-1', '1,5', '.5', '']) expect(parseAmount(bad, 2), bad).toBeUndefined()
  })

  it('prices and sizes Phoenix lots per market', () => {
    expect(price(554_600n, 'SOL')).toBe('$55.46')
    expect(price(4_399_000n, 'BTC')).toBe('$43,990.00')
    expect(size(-250n, 'SOL')).toBe('-2.5 SOL')
  })
})
