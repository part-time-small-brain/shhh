import { describe, expect, it, vi } from 'vitest'

vi.mock('./config.ts', () => ({ ALIAS_RPC_URL: 'https://alias.example', SERVER_URL: 'https://server.example' }))
const { depositRoom } = await import('./usePool.ts')

const pool = (totalCollateral: bigint) => ({ userCap: 50n, poolCap: 500n, totalCollateral }) as never

describe('depositRoom', () => {
  it("is the smaller of your cap and the whole pool's, and never negative", () => {
    expect(depositRoom({ pool: pool(0n), user: null })).toBe(50n)
    expect(depositRoom({ pool: pool(480n), user: null })).toBe(20n)
    expect(depositRoom({ pool: pool(510n), user: null })).toBe(0n)
    expect(depositRoom({ pool: pool(100n), user: { collateral: 45n } as never })).toBe(5n)
    expect(depositRoom({ pool: pool(100n), user: { collateral: -9n } as never })).toBe(50n)
  })
})
