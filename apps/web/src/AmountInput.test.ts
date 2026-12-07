import { describe, expect, it } from 'vitest'
import { amountProblem } from './AmountInput.tsx'

describe('amountProblem', () => {
  it.each(['40,5', '1,000', '4 0', '1.2.3', '40.', '1e3', '-5', '0', ''])('refuses %j instead of sending another amount', (text) => {
    expect(amountProblem(text)).toBeDefined()
  })

  it.each(['40', '40.5', '0.000001'])('takes %j', (text) => {
    expect(amountProblem(text)).toBeUndefined()
  })
})
