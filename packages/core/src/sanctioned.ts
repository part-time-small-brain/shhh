import { type Address, address } from '@solana/kit'

const SANCTIONED: ReadonlySet<Address> = new Set([
  address('42RLPACwZPx3vYYmxSueqsogfynBDqXK298EDsNoyoHi'),
  address('6wjqWWra8ombzaw6VHrG5xpQ972jCYF6bbHiFCbWmr4U'),
  address('Fc1EwQUZyTEagaDvA1utHXCcZNyG1x2PLt2DfNu1cJdH'),
  address('FuCC7GoYwt5TsNTjWL23Xx9UKCvC18chjMEFPL3vJDCC'),
])

export function sanctionsRefusal(addresses: readonly (Address | undefined)[]): string | undefined {
  const sanctioned = addresses.find((candidate) => candidate !== undefined && SANCTIONED.has(candidate))
  return sanctioned ? `${sanctioned} is on OFAC's sanctions list` : undefined
}
