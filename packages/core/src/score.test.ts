import { describe, expect, it } from 'vitest'
import { type ChunkInput, chunkBits, type Deposit, level } from './score.ts'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const now = 100 * DAY
const usdc = (dollars: number) => BigInt(dollars) * 1_000_000n
const deposits = (count: number, dollars: number, at = now - DAY): Deposit[] =>
  Array.from({ length: count }, () => ({ amount: usdc(dollars), at }))
const chunk = (overrides: Partial<ChunkInput> = {}): ChunkInput => ({
  gross: usdc(10),
  arrivesAt: now + 2 * DAY,
  depositAt: now,
  ownDeposit: usdc(100),
  sameToken: false,
  sharedProvider: false,
  windowMs: 7 * DAY,
  fee: (gross) => gross / 200n + 400_000n,
  ...overrides,
})

describe('privacy score', () => {
  it('counts only deposits at least as large, old enough and inside the window', () => {
    const crowd = [
      ...deposits(128, 50, now),
      ...deposits(100, 5, now),
      ...deposits(50, 50, now + 2 * DAY - 60_000),
      ...deposits(50, 50, now - 6 * DAY),
    ]
    expect(chunkBits(chunk(), crowd)).toBe(7)
  })

  it('takes bits away for a short wait and for the same token, never going below zero', () => {
    const crowd = deposits(256, 50)
    expect(chunkBits(chunk({ arrivesAt: now + 30 * 60_000 }), crowd)).toBe(4)
    expect(chunkBits(chunk({ arrivesAt: now + 2 * HOUR }), crowd)).toBe(6)
    expect(chunkBits(chunk({ sameToken: true }), crowd)).toBe(7)
    expect(chunkBits(chunk({ arrivesAt: now + 60_000, sameToken: true }), deposits(4, 50))).toBe(0)
  })

  it('scores zero when the withdrawal is within a fee of the own deposit or the crowd is one', () => {
    expect(chunkBits(chunk({ gross: usdc(100) - 300_000n }), deposits(1_000, 500))).toBe(0)
    expect(chunkBits(chunk(), deposits(1, 50))).toBe(0)
  })

  it("scores a plan's total only against deposits inside the band the planner allows, which replaces the one-fee check", () => {
    const near = [...deposits(10, 100), ...deposits(1_000, 500)]
    expect(chunkBits(chunk({ upTo: usdc(101) }), near)).toBeLessThan(chunkBits(chunk(), near))
    expect(chunkBits(chunk({ gross: usdc(100) - 300_000n, upTo: usdc(101) }), deposits(200, 100))).toBeGreaterThan(0)
  })

  it('scores red when one RPC provider serves both sides, whatever the crowd and the wait', () => {
    const crowd = deposits(1_000, 500)
    expect(level(chunkBits(chunk(), crowd))).toBe('green')
    expect(level(chunkBits(chunk({ sharedProvider: true }), crowd))).toBe('red')
  })

  it('maps bits to the colours the app shows', () => {
    expect([level(7), level(6.9), level(4), level(3.99)]).toEqual(['green', 'yellow', 'yellow', 'red'])
  })
})
