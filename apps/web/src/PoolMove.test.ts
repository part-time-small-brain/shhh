import { describe, expect, it, vi } from 'vitest'

vi.mock('./config.ts', () => ({ ALIAS_RPC_URL: 'https://alias.example', SERVER_URL: 'https://server.example' }))
const { capNote, deficitShare } = await import('./PoolMove.tsx')

describe('deficitShare', () => {
  it('is zero while insurance is not negative', () => {
    expect(deficitShare(1_000_000n, { insurance: 0n, totalCollateral: 10_000_000n })).toBe(0n)
    expect(deficitShare(1_000_000n, { insurance: 5n, totalCollateral: 10_000_000n })).toBe(0n)
  })

  it('rounds the debit up like withdrawal_debit, so the shown total never undercounts', () => {
    const pool = { insurance: -1n, totalCollateral: 3n }
    expect(1n + deficitShare(1n, pool)).toBe(2n)
    expect(deficitShare(1_000_000n, { insurance: -1_000_000n, totalCollateral: 10_000_000n })).toBe(111_112n)
  })

  it('shows no share when nothing backs the pool, where the program refuses instead', () => {
    expect(deficitShare(1_000_000n, { insurance: -10_000_000n, totalCollateral: 10_000_000n })).toBe(0n)
  })
})

describe('capNote', () => {
  it('names a set cap and says nothing when caps are off', () => {
    expect(capNote(50_000_000n)).toBe('Max $50.00 per account. ')
    expect(capNote(2n ** 64n - 1n)).toBe('')
  })
})
