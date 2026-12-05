import { type Chunk, grossFor, type RailTerms } from '@nameless/core'

export const GAS = 10_000_000n
const DEPOSITS = [30_000_000n, 40_000_000n, 50_000_000n]
const LATER_MS: [number, number] = [30 * 60_000, 90 * 60_000]

export const sol = (lamports: bigint) => `${Number(lamports) / 1e9} SOL`
const randomBelow = (n: number) => crypto.getRandomValues(new Uint32Array(1))[0]! % n

export const gasDeposit = () => DEPOSITS[randomBelow(DEPOSITS.length)]!

export function gasChunks(terms: RailTerms, deposit: bigint, later: boolean): Chunk[] {
  if (GAS < terms.minWithdrawal) throw new Error(`Privacy Cash's minimum SOL withdrawal is above ${sol(GAS)} right now`)
  if (grossFor(GAS, terms.fee) > deposit) throw new Error(`Privacy Cash's SOL fee would take more than ${sol(deposit)} right now`)
  const [low, high] = LATER_MS
  return [{ amount: GAS, atMs: later ? low + randomBelow(high - low) : 0 }]
}
