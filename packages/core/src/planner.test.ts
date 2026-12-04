import { describe, expect, it } from 'vitest'
import { grossFor, planFunding, type PrivacyLevel, type RailTerms } from './planner.ts'

const USDC = 1_000_000n
// Privacy Cash SDK withdrawSPL.ts:66-67, with /config values read 2026-12-04: float math, fee taken out of the request
const PRIVACY_CASH: RailTerms = {
  minWithdrawal: 2n * USDC,
  fee: (gross) => BigInt(Math.floor(Number(gross) * 0.0035 + 1e6 * 0.4091491035163644)),
}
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
          for (const { amount } of chunks) {
            const gross = grossFor(amount, PRIVACY_CASH.fee)
            expect(amount).toBeGreaterThanOrEqual(PRIVACY_CASH.minWithdrawal)
            expect(significantDigits(amount)).toBeLessThanOrEqual(2)
            expect(gross - PRIVACY_CASH.fee(gross)).toBe(amount)
            expect(gross - 1n - PRIVACY_CASH.fee(gross - 1n)).toBeLessThan(amount)
          }
          const spent = sum(chunks.map((c) => grossFor(c.amount, PRIVACY_CASH.fee)))
          const funded = sum(chunks.map((c) => c.amount))
          expect(spent).toBeLessThanOrEqual(deposit)
          expect((deposit - spent) * 19n).toBeGreaterThanOrEqual(funded)
        }
      })
    }
  }

  it('still lands every chunk round and within the deposit when the rail fee rises before it is sent', () => {
    // fixed USDC fee seen 0.397 on 12-03 and 0.409 on 12-04
    const raised: RailTerms['fee'] = (gross) => BigInt(Math.floor(Number(gross) * 0.0035 + 1e6 * 0.45))
    for (const random of randoms) {
      const deposit = 100n * USDC
      const chunks = planFunding(deposit, 'max', PRIVACY_CASH, random)
      for (const { amount } of chunks) expect(grossFor(amount, raised) - raised(grossFor(amount, raised))).toBe(amount)
      expect(sum(chunks.map((c) => grossFor(c.amount, raised)))).toBeLessThanOrEqual(deposit)
    }
  })

  it('refuses a rail fee that never settles instead of looping', () => {
    expect(() => grossFor(5n * USDC, (gross) => gross)).toThrow('does not settle')
  })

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
