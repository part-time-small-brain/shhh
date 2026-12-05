import { type Address, address } from '@solana/kit'
import { describe, expect, it } from 'vitest'
import { sanctionsRefusal } from './sanctioned.ts'

const SDN = [
  '42RLPACwZPx3vYYmxSueqsogfynBDqXK298EDsNoyoHi',
  '6wjqWWra8ombzaw6VHrG5xpQ972jCYF6bbHiFCbWmr4U',
  'Fc1EwQUZyTEagaDvA1utHXCcZNyG1x2PLt2DfNu1cJdH',
  'FuCC7GoYwt5TsNTjWL23Xx9UKCvC18chjMEFPL3vJDCC',
] as Address[]
const wallet = address('97rSMQUukMDjA7PYErccyx7ZxbHvSDaeXp2ig5BwSrTf')
const shared = address('9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM')

describe('sanctionsRefusal', () => {
  it.each(SDN)('refuses %s and names it', (sanctioned) => {
    expect(sanctionsRefusal([sanctioned])).toBe(`${sanctioned} is on OFAC's sanctions list`)
  })

  it('matches whole addresses only: not a prefix, not another case', () => {
    const [first] = SDN as [Address]
    expect(sanctionsRefusal([first.slice(0, -1) as Address, first.toLowerCase() as Address, `${first}1` as Address])).toBeUndefined()
  })

  it('checks every shared account and the funder, not only the wallet', () => {
    expect(sanctionsRefusal([wallet, shared, SDN[3]!, undefined])).toContain(SDN[3])
    expect(sanctionsRefusal([wallet, shared, SDN[1]!])).toContain(SDN[1])
  })

  it('lets clean wallets, an unknown funder and an empty list through', () => {
    expect(sanctionsRefusal([wallet, shared, undefined])).toBeUndefined()
    expect(sanctionsRefusal([])).toBeUndefined()
  })
})
