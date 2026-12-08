import { describe, expect, it } from 'vitest'
import { depositCeiling, grossFor, planFunding, planSweep, type PrivacyLevel, type RailTerms } from './planner.ts'

const USDC = 1_000_000n
// Privacy Cash SDK withdrawSPL.ts:66-67, with its /config values: float math, fee taken out of the request
const PRIVACY_CASH: RailTerms = {
  minWithdrawal: 2n * USDC,
  fee: (gross) => BigInt(Math.floor(Number(gross) * 0.0035 + 1e6 * 0.4091491035163644)),
}
const NO_MINIMUM: RailTerms = { minWithdrawal: 0n, fee: (gross) => gross - (gross * 10_000n) / 10_010n }
const LEVELS: PrivacyLevel[] = ['fast', 'max']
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
            expect(significantDigits(amount)).toBeLessThanOrEqual(3)
            expect(gross - PRIVACY_CASH.fee(gross)).toBe(amount)
            expect(gross - 1n - PRIVACY_CASH.fee(gross - 1n)).toBeLessThan(amount)
          }
          const spent = sum(chunks.map((c) => grossFor(c.amount, PRIVACY_CASH.fee)))
          const funded = sum(chunks.map((c) => c.amount))
          expect(spent).toBeLessThanOrEqual(deposit)
          const heldBack = deposit - spent
          const ceiling = depositCeiling(chunks, PRIVACY_CASH)
          expect(ceiling).toBeGreaterThanOrEqual(deposit)
          expect(ceiling * 100n).toBeLessThanOrEqual(deposit * 103n + 100n * 4n * PRIVACY_CASH.fee(deposit) + 100n * 15n * PRIVACY_CASH.fee(0n))
          for (const { amount } of chunks) expect(deposit - grossFor(amount, PRIVACY_CASH.fee)).toBeGreaterThan(PRIVACY_CASH.fee(deposit))
          expect(heldBack * 1_000n).toBeGreaterThanOrEqual(funded)
          expect(heldBack * 50n).toBeLessThanOrEqual(deposit + 50n * (2n * PRIVACY_CASH.fee(deposit) + PRIVACY_CASH.minWithdrawal))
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
      expect(() => planFunding(10n * USDC, 'max', PRIVACY_CASH, random)).toThrow('too small for max')
      expect(() => planFunding(2n * USDC, 'fast', PRIVACY_CASH, random)).toThrow('too small for fast')
    }
  })

  it('never plans a zero chunk on a rail with no withdrawal minimum', () => {
    expect(() => planFunding(1n, 'fast', NO_MINIMUM)).toThrow('too small for fast')
  })

  it('spaces every chunk within its window, the first and the only fast one included', () => {
    const minute = 60_000
    for (const random of randoms) {
      for (const [level, low, high] of [
        ['fast', minute, 3 * minute],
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

describe('depositCeiling', () => {
  const CLOAK: RailTerms = { minWithdrawal: USDC, fee: (gross) => 450_000n + (gross * 3n) / 1_000n }
  const NIMBUS: RailTerms = { minWithdrawal: 0n, fee: (gross) => gross - (gross * 10_000n) / 10_010n }
  it('never puts the real deposit outside the band, on any rail, speed or draw', () => {
    for (const rail of [PRIVACY_CASH, CLOAK, NIMBUS]) {
      for (const level of LEVELS) {
        for (const deposit of [5n * USDC, 47_123_456n, 1_000n * USDC, 250_000n * USDC]) {
          for (const random of randoms.slice(0, 60)) {
            let chunks
            try {
              chunks = planFunding(deposit, level, rail, random)
            } catch {
              continue
            }
            expect(depositCeiling(chunks, rail)).toBeGreaterThanOrEqual(deposit)
          }
        }
      }
    }
  })
})

describe('planSweep', () => {
  const BALANCES = [2_500_000n, 4_409_150n, 7_873_219n, 10n * USDC, 123_456_789n, 99_999_999_999n]

  it('sends a round amount the balance covers with its fee, never the exact odd leftover', () => {
    for (const balance of BALANCES) {
      for (const random of randoms) {
        const sweep = planSweep(balance, PRIVACY_CASH, 0, random)
        if (!sweep) continue
        const gross = grossFor(sweep.amount, PRIVACY_CASH.fee)
        expect(significantDigits(sweep.amount)).toBeLessThanOrEqual(3)
        expect(sweep.amount).toBeGreaterThanOrEqual(PRIVACY_CASH.minWithdrawal)
        expect(gross).toBeLessThanOrEqual(balance)
      }
    }
    expect(planSweep(123_456_789n, PRIVACY_CASH, 0)?.amount).toBe(122_000_000n)
  })

  it('leaves dust it cannot withdraw at the rail minimum instead of sending less', () => {
    for (const balance of [0n, 1n, PRIVACY_CASH.minWithdrawal, grossFor(PRIVACY_CASH.minWithdrawal, PRIVACY_CASH.fee) - 1n]) {
      expect(planSweep(balance, PRIVACY_CASH, 0)).toBeUndefined()
    }
    expect(planSweep(grossFor(PRIVACY_CASH.minWithdrawal, PRIVACY_CASH.fee), PRIVACY_CASH, 0)?.amount).toBe(PRIVACY_CASH.minWithdrawal)
  })

  it('leaves a leftover the fee eats whole on a rail with no withdrawal minimum, instead of a zero withdrawal', () => {
    expect(planSweep(1n, NO_MINIMUM, 0)).toBeUndefined()
    expect(planSweep(2n, NO_MINIMUM, 0)?.amount).toBe(1n)
  })

  it('waits 10 to 60 minutes after the last withdrawal', () => {
    const minute = 60_000
    for (const random of randoms) {
      const { atMs } = planSweep(10n * USDC, PRIVACY_CASH, 7 * minute, random)!
      expect(atMs - 7 * minute).toBeGreaterThanOrEqual(10 * minute)
      expect(atMs - 7 * minute).toBeLessThan(60 * minute)
    }
  })
})
