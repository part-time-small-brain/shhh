import { describe, expect, it } from 'vitest'
import { cancelled, errorText, parseAmount, price, size, usd, usdExact } from './format.ts'

describe('money display', () => {
  it('rounds balances down and losses away from zero, never flattering the account', () => {
    expect(usd(19_769_999n)).toBe('$19.76')
    expect(usd(9_999n)).toBe('$0.00')
    expect(usd(-1_230_001n)).toBe('-$1.24')
    expect(usd(-1_230_000n)).toBe('-$1.23')
  })

  it('shows fees to the atom so a sub-cent fee never reads as free', () => {
    expect(usdExact(5_000n)).toBe('$0.005')
    expect(usdExact(10_000n)).toBe('$0.01')
    expect(usdExact(2_000_000n)).toBe('$2.00')
  })

  it('parses exact amounts and refuses anything it would have to round', () => {
    expect(parseAmount('19.76', 6)).toBe(19_760_000n)
    expect(parseAmount(' 0.1 ', 2)).toBe(10n)
    expect(parseAmount('5', 4)).toBe(50_000n)
    expect(parseAmount('7', 0)).toBe(7n)
    for (const bad of ['0.001', '1e3', '-1', '1,5', '.5', '']) expect(parseAmount(bad, 2), bad).toBeUndefined()
    expect(parseAmount('0.5', 0)).toBeUndefined()
  })

  it('prices and sizes Phoenix lots with the market decimals', () => {
    expect(price(554_600n, 2)).toBe('$55.46')
    expect(price(4_399_000n, 4)).toBe('$43,990.00')
    expect(size(-250n, 2, 'SOL')).toBe('-2.5 SOL')
  })
})

describe('a wallet that refuses', () => {
  it('never shows [object Object], and tells a cancel from a real failure', () => {
    expect(errorText({})).toBe('no reason given')
    expect(errorText({ code: 4001, message: 'User rejected the request.' })).toBe('User rejected the request.')
    expect([{}, undefined, { code: 4001 }, new Error('User rejected the request.'), Object.assign(new Error(''), { code: 4001 })].every(cancelled)).toBe(true)
    expect([{ code: -32603, message: 'Internal error' }, new Error('access denied'), new Error('wallet signs non-deterministically')].some(cancelled)).toBe(false)
  })
})
