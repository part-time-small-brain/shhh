import { describe, expect, it, vi } from 'vitest'

vi.mock('./config.ts', () => ({ ALIAS_RPC_URL: 'https://alias.example', SERVER_URL: 'https://server.example' }))
const { cover } = await import('./cover.ts')

describe('cover', () => {
  it('takes only what the private account is short of, and waits until it shows', async () => {
    vi.useFakeTimers()
    const held = vi.fn(async () => 10n).mockResolvedValueOnce(4n).mockResolvedValueOnce(4n)
    const takeOut = vi.fn(async () => {})
    const covered = cover(10n, held, takeOut)
    await vi.advanceTimersByTimeAsync(3_000)
    await covered
    expect(takeOut.mock.calls).toEqual([[6n]])
    await cover(10n, held, takeOut)
    expect(takeOut).toHaveBeenCalledOnce()
    vi.useRealTimers()
  })

  it('keeps watching when a withdrawal may have been sent, so a retry never takes it out twice, and stops at once when it was not', async () => {
    vi.useFakeTimers()
    const held = vi.fn(async () => 10n).mockResolvedValueOnce(0n).mockResolvedValueOnce(0n)
    const covered = cover(10n, held, async () => Promise.reject(new Error('connection lost. It may still have gone through: check your balance before trying again')))
    await vi.advanceTimersByTimeAsync(3_000)
    await covered
    await expect(cover(20n, held, async () => Promise.reject(new Error('InsufficientMargin')))).rejects.toThrow('InsufficientMargin')
    vi.useRealTimers()
  })
})
