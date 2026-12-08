import { describe, expect, it, vi } from 'vitest'

vi.mock('./config.ts', () => ({ ALIAS_RPC_URL: 'https://alias.example', SERVER_URL: 'https://server.example' }))
const { cannotMoveIn, coverFromPool, deficitShare, fitting, hasLanded, moveProblem } = await import('./PoolMove.tsx')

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

describe('what moves into the pool by itself', () => {
  const USDC = 1_000_000n
  const live = (aliasUsdc: bigint, pool: object = {}) =>
    ({
      pool: { markets: [], depositFee: 10_000n, userCap: 50n * USDC, poolCap: 500n * USDC, totalCollateral: 0n, paused: false, chargeRent: true, ...pool },
      user: null,
      markets: new Map(),
      aliasUsdc,
      usdcLockedToPool: false,
      lamportsPerByte: 6_960n,
    }) as never

  it('follows payments that landed, never the balance, so money taken out to withdraw stays out', () => {
    expect(hasLanded(0n, { live: live(40n * USDC), busy: false, held: false })).toBe(false)
    expect(hasLanded(10n * USDC, { live: live(40n * USDC), busy: false, held: false })).toBe(true)
  })

  it('waits until the RPC shows the money and no other transaction is running', () => {
    expect(hasLanded(10n * USDC, { live: undefined, busy: false, held: false })).toBe(false)
    expect(hasLanded(10n * USDC, { live: live(9n * USDC), busy: false, held: false })).toBe(false)
    expect(hasLanded(10n * USDC, { live: live(10n * USDC), busy: true, held: false })).toBe(false)
    expect(hasLanded(10n * USDC, { live: live(10n * USDC), busy: false, held: true })).toBe(false)
  })

  it('leaves it in the private account when the pool would refuse it', () => {
    expect(moveProblem(live(0n), 10n * USDC)).toBeUndefined()
    expect(moveProblem(live(0n), 10_000n)).toBe('Too little to move into the pool.')
    expect(moveProblem(live(0n, { paused: true }), 10n * USDC)).toBe('Deposits are paused.')
    expect(moveProblem(live(0n, { totalCollateral: 500n * USDC }), 10n * USDC)).toBe('The pool has no room for more from you.')
  })

  it('moves what fits under the caps after the fee, never more than landed', () => {
    expect(fitting(live(0n), 60n * USDC)).toBe(50n * USDC + 10_000n)
    expect(fitting(live(0n), 10n * USDC)).toBe(10n * USDC)
  })
})

describe('cannotMoveIn', () => {
  it('keeps another way out for private-account money only when the pool will not take it', () => {
    const live = (aliasUsdc: bigint, paused: boolean) => ({ pool: { markets: [], depositFee: 10_000n, userCap: 50_000_000n, poolCap: 50_000_000n, totalCollateral: 0n, paused }, user: null, markets: new Map(), aliasUsdc }) as never
    expect(cannotMoveIn({ live: live(5_000_000n, true) })).toBe(true)
    expect(cannotMoveIn({ live: live(5_000_000n, false) })).toBe(false)
    expect(cannotMoveIn({ live: live(0n, true) })).toBe(false)
  })
})

describe('coverFromPool', () => {
  it('takes only what the private account is short of, and waits until it shows', async () => {
    vi.useFakeTimers()
    const held = vi.fn(async () => 10n).mockResolvedValueOnce(4n).mockResolvedValueOnce(4n)
    const takeOut = vi.fn(async () => {})
    const covered = coverFromPool(10n, held, takeOut)
    await vi.advanceTimersByTimeAsync(3_000)
    await covered
    expect(takeOut.mock.calls).toEqual([[6n]])
    await coverFromPool(10n, held, takeOut)
    expect(takeOut).toHaveBeenCalledOnce()
    vi.useRealTimers()
  })

  it('keeps watching when a withdrawal may have been sent, so a retry never takes it out twice, and stops at once when it was not', async () => {
    vi.useFakeTimers()
    const held = vi.fn(async () => 10n).mockResolvedValueOnce(0n).mockResolvedValueOnce(0n)
    const covered = coverFromPool(10n, held, async () => Promise.reject(new Error('connection lost. It may still have gone through: check your balance before trying again')))
    await vi.advanceTimersByTimeAsync(3_000)
    await covered
    await expect(coverFromPool(20n, held, async () => Promise.reject(new Error('InsufficientMargin')))).rejects.toThrow('InsufficientMargin')
    vi.useRealTimers()
  })
})
