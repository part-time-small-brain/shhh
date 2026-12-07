import { describe, expect, it } from 'vitest'
import { amountProblem, typedAmount } from './AmountInput.tsx'

describe('amountProblem', () => {
  it.each(['40,5', '1,000', '4 0', '1.2.3', '40.', '1e3', '-5', '0', ''])('refuses %j instead of sending another amount', (text) => {
    expect(amountProblem(text)).toBeDefined()
  })

  it.each(['40', '40.5', '0.000001'])('takes %j', (text) => {
    expect(amountProblem(text)).toBeUndefined()
  })
})

describe('typedAmount', () => {
  const type = (keys: string) => [...keys].reduce((shown, key) => typedAmount(shown + key, shown), '')

  it('keeps letters, signs and spaces out', () => {
    expect(type('1djfnvj')).toBe('1')
    expect(type('-4 0$')).toBe('40')
    expect(typedAmount('1 djfnvj', '12')).toBe('12')
    expect(['$40', '40 ', '40.50 USDC'].map((pasted) => typedAmount(pasted, ''))).toEqual(['40', '40', '40.50'])
  })

  it('never turns a comma into a bigger amount', () => {
    expect([type('40,5'), typedAmount('40,5', ''), typedAmount('1,000', ''), typedAmount('1,000.50', '')]).toEqual(['40.5', '40.5', '1.000', ''])
  })

  it('stops at one dot and six decimals', () => {
    expect(type('1.2.3456789')).toBe('1.234567')
  })
})
