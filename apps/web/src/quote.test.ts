import type { RailTerms } from '@shhh/core'
import { describe, expect, it, vi } from 'vitest'

vi.mock('./config.ts', () => ({ SERVER_URL: 'https://server.example' }))
vi.mock('./rails.ts', () => ({ RAILS: {} }))
const { assertStillQuoted, quotedPlan } = await import('./quote.ts')

const USDC = 1_000_000n
const DAY = 86_400_000
const terms = (fixed: bigint, minWithdrawal = 2n * USDC): RailTerms => ({ minWithdrawal, fee: () => fixed })
const chunks = [{ amount: 20n * USDC, atMs: 0 }, { amount: 10n * USDC, atMs: 0 }]

describe('assertStillQuoted', () => {
  const plan = quotedPlan({ rail: 'privacy-cash', terms: terms(400_000n), crowd: undefined }, 40n * USDC, chunks, undefined)

  it('sends nothing on a higher fee or minimum than the user saw', () => {
    expect(() => assertStillQuoted(plan, terms(400_001n))).toThrow('fees changed')
    expect(() => assertStillQuoted(plan, terms(400_000n, 10n * USDC + 1n))).toThrow('fees changed')
  })

  it('goes ahead on the same or a lower fee', () => {
    expect(() => assertStillQuoted(plan, terms(400_000n))).not.toThrow()
    expect(() => assertStillQuoted(plan, terms(0n, 0n))).not.toThrow()
  })
})

describe('quotedPlan', () => {
  it('deposits the arrival plus the fee on a rail that pays out itself, and what the user typed on a pool rail', () => {
    const quote = { terms: terms(100n), crowd: undefined }
    expect(quotedPlan({ rail: 'magicblock', ...quote }, 99n * USDC, chunks, undefined).deposit).toBe(30n * USDC + 200n)
    expect(quotedPlan({ rail: 'cloak', ...quote }, 99n * USDC, chunks, undefined).deposit).toBe(99n * USDC)
  })

  it('scores every payment 0 bits and keeps the reason when one RPC provider serves both sides, whatever the crowd', () => {
    const crowd = { windowMs: 7 * DAY, deposits: Array.from({ length: 1_000 }, () => ({ amount: 500n * USDC, at: Date.now() - DAY })) }
    const quote = { rail: 'privacy-cash' as const, terms: terms(USDC / 10n), crowd }
    const later = [{ amount: 10n * USDC, atMs: 2 * DAY }]
    const separate = quotedPlan(quote, 100n * USDC, later, undefined)
    expect(separate.bits![0]).toBeGreaterThanOrEqual(7)
    expect(separate.sharedRpc).toBeUndefined()
    expect(quotedPlan(quote, 100n * USDC, later, 'one provider')).toMatchObject({ bits: [0, 0], sharedRpc: 'one provider' })
  })
})
