import { describe, expect, it } from 'vitest'
import { GAS, gasChunks } from './gas.ts'

const solTerms = (rent: number, min = 10_000_000n) => ({
  minWithdrawal: min,
  fee: (gross: bigint) => BigInt(Math.floor(Number(gross) * 0.0035 + 1e9 * rent)),
})

describe('gasChunks', () => {
  it('refuses before the wallet deposits when the rail minimum is above the gas amount', () => {
    expect(() => gasChunks(solTerms(0.006, 20_000_000n), 30_000_000n, false)).toThrow('minimum SOL withdrawal')
  })

  it('refuses when the rail fee would strand the deposit', () => {
    expect(() => gasChunks(solTerms(0.021), 30_000_000n, false)).toThrow('SOL fee')
    expect(gasChunks(solTerms(0.021), 40_000_000n, false)).toEqual([{ amount: GAS, atMs: 0 }])
  })

  it('waits 30 to 90 minutes when asked to', () => {
    for (let i = 0; i < 50; i++) {
      const [chunk] = gasChunks(solTerms(0.006), 30_000_000n, true)
      expect(chunk!.atMs).toBeGreaterThanOrEqual(30 * 60_000)
      expect(chunk!.atMs).toBeLessThan(90 * 60_000)
    }
  })
})
