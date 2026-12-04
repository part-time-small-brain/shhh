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

function significantDigits(amount: bigint): number {
  return amount.toString().replace(/0+$/, '').length
}

describe('planFunding', () => {
  for (const level of LEVELS) {
    for (const deposit of DEPOSITS) {
      it(`${level} ${deposit}: round chunks, never the deposit, never overspends`, () => {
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
          const plan = planFunding(deposit, level, PRIVACY_CASH, random)
          for (const { amount } of plan.chunks) {
            expect(amount).toBeGreaterThanOrEqual(PRIVACY_CASH.minWithdrawal)
            expect(significantDigits(amount)).toBeLessThanOrEqual(2)
          }
          expect(plan.leftInRail * 20n).toBeGreaterThanOrEqual(deposit - plan.fees)
          expect(plan.leftInRail).toBeGreaterThanOrEqual(0n)
          expect(plan.funded + plan.fees + plan.leftInRail).toBe(deposit)
        }
      })
    }
  }

  it('fails the same way for every random draw when the deposit is too small for the level', () => {
    for (const random of randoms) {
      expect(planFunding(10n * USDC, 'fast', PRIVACY_CASH, random).chunks).toHaveLength(1)
      expect(() => planFunding(10n * USDC, 'balanced', PRIVACY_CASH, random)).toThrow('too small for balanced')
      expect(() => planFunding(10n * USDC, 'max', PRIVACY_CASH, random)).toThrow('too small for max')
      expect(() => planFunding(2n * USDC, 'fast', PRIVACY_CASH, random)).toThrow('too small for fast')
    }
  })

  it('charges a fee per chunk that covers the rail taking its fee out of the withdrawal', () => {
    const plan = planFunding(1_000n * USDC, 'balanced', PRIVACY_CASH, seeded(7))
    let fees = 0n
    for (const { amount } of plan.chunks) {
      let gross = amount
      while (gross - BigInt(Math.floor(Number(gross) * 0.0035 + 397_000)) < amount) gross++
      fees += gross - amount
    }
    expect(plan.fees).toBeGreaterThanOrEqual(fees)
    expect(plan.fees - fees).toBeLessThanOrEqual(BigInt(plan.chunks.length))
  })

  it('never makes fast wait, and spaces the other levels within their windows', () => {
    const minute = 60_000
    for (const random of randoms) {
      const fast = planFunding(1_000n * USDC, 'fast', PRIVACY_CASH, random)
      expect(fast.chunks.map((c) => c.atMs)).toEqual([0])
      for (const [level, low, high] of [
        ['balanced', 2 * minute, 8 * minute],
        ['max', 30 * minute, 90 * minute],
      ] as const) {
        const { chunks, durationMs } = planFunding(1_000n * USDC, level, PRIVACY_CASH, random)
        expect(chunks[0]?.atMs).toBe(0)
        for (let i = 1; i < chunks.length; i++) {
          const gap = chunks[i]!.atMs - chunks[i - 1]!.atMs
          expect(gap).toBeGreaterThanOrEqual(low)
          expect(gap).toBeLessThan(high)
        }
        expect(durationMs).toBe(chunks.at(-1)?.atMs)
      }
    }
  })
})
