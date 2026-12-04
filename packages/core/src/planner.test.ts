import { describe, expect, it } from 'vitest'
import { planFunding, type PrivacyLevel, type RailTerms } from './planner.ts'

const USDC = 1_000_000n
const PRIVACY_CASH: RailTerms = { feeBps: 35n, fixedFee: 397_000n, minWithdrawal: 2n * USDC }
const LEVELS: PrivacyLevel[] = ['fast', 'balanced', 'max']
const DEPOSITS = [10n * USDC, 47_123_456n, 100n * USDC, 1_234_560_000n, 10_000n * USDC, 250_000n * USDC]

function seeded(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t)
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32
  }
}

const randoms = [() => 0, () => 0.999_999_9, ...Array.from({ length: 300 }, (_, i) => seeded(i))]

// Privacy Cash SDK withdrawSPL.ts:66-67: the fee comes out of the requested amount, in float math
function privacyCashReceives(gross: bigint): bigint {
  return gross - BigInt(Math.floor(Number(gross) * 0.0035 + 1_000_000 * 0.397))
}

function significantDigits(amount: bigint): number {
  return amount.toString().replace(/0+$/, '').length
}

const sum = (values: bigint[]) => values.reduce((a, b) => a + b, 0n)

describe('planFunding', () => {
  for (const level of LEVELS) {
    for (const deposit of DEPOSITS) {
      it(`${level} ${deposit}: exact round chunks, never near the deposit, never overspends`, () => {
        let plannable = true
        try {
          planFunding(deposit, level, PRIVACY_CASH, () => 0)
        } catch {
          plannable = false
        }
        for (const random of randoms) {
          if (!plannable) {
            expect(() => planFunding(deposit, level, PRIVACY_CASH, random)).toThrow('too small')
            continue
          }
          const chunks = planFunding(deposit, level, PRIVACY_CASH, random)
          for (const { amount, gross } of chunks) {
            expect(amount).toBeGreaterThanOrEqual(PRIVACY_CASH.minWithdrawal)
            expect(significantDigits(amount)).toBeLessThanOrEqual(2)
            expect(privacyCashReceives(gross)).toBe(amount)
            expect(privacyCashReceives(gross - 1n)).toBeLessThan(amount)
          }
          const spent = sum(chunks.map((c) => c.gross))
          const funded = sum(chunks.map((c) => c.amount))
          expect(spent).toBeLessThanOrEqual(deposit)
          expect((deposit - spent) * 19n).toBeGreaterThanOrEqual(funded)
        }
      })
    }
  }

  it('fails the same way for every random draw when the deposit is too small for the level', () => {
    for (const random of randoms) {
      expect(planFunding(10n * USDC, 'fast', PRIVACY_CASH, random)).toHaveLength(1)
      expect(() => planFunding(10n * USDC, 'balanced', PRIVACY_CASH, random)).toThrow('too small for balanced')
      expect(() => planFunding(10n * USDC, 'max', PRIVACY_CASH, random)).toThrow('too small for max')
      expect(() => planFunding(2n * USDC, 'fast', PRIVACY_CASH, random)).toThrow('too small for fast')
    }
  })

  it('never makes fast wait, and spaces every other chunk, the first included, within its window', () => {
    const minute = 60_000
    for (const random of randoms) {
      expect(planFunding(1_000n * USDC, 'fast', PRIVACY_CASH, random).map((c) => c.atMs)).toEqual([0])
      for (const [level, low, high] of [
        ['balanced', 2 * minute, 8 * minute],
        ['max', 30 * minute, 90 * minute],
      ] as const) {
        let previous = 0
        for (const { atMs } of planFunding(1_000n * USDC, level, PRIVACY_CASH, random)) {
          expect(atMs - previous).toBeGreaterThanOrEqual(low)
          expect(atMs - previous).toBeLessThan(high)
          previous = atMs
        }
      }
    }
  })
})
