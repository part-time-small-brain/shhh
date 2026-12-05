import { address } from '@solana/kit'
import { describe, expect, it, vi } from 'vitest'
import { earliestFunder } from './owner.ts'

const main = address('97rSMQUukMDjA7PYErccyx7ZxbHvSDaeXp2ig5BwSrTf')
const funder = address('CFupopDymBDnia6zh8vRxY6oKJp8WPaKahv4ooFebyEw')
const later = address('9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM')

function fakeRpc(signatures: string[], payers: Record<string, string | null>, failing = false) {
  const rpc = {
    getSignaturesForAddress: vi.fn(() => ({
      send: async () => {
        if (failing) throw new Error('rate limited')
        return signatures.map((signature) => ({ signature }))
      },
    })),
    getTransaction: vi.fn((signature: string) => ({
      send: async () => (payers[signature] === null ? null : { transaction: { message: { accountKeys: [payers[signature]] } } }),
    })),
  }
  return rpc as typeof rpc & Parameters<typeof earliestFunder>[0]
}

describe('earliestFunder', () => {
  it('returns the fee payer of the oldest transaction it can see, not the newest', async () => {
    const rpc = fakeRpc(['newest', 'oldest'], { newest: later, oldest: funder })
    expect(await earliestFunder(rpc, main)).toBe(funder)
    expect(rpc.getSignaturesForAddress).toHaveBeenCalledWith(main, { limit: 1000 })
    expect(rpc.getTransaction).toHaveBeenCalledWith('oldest', { encoding: 'json', maxSupportedTransactionVersion: 0 })
  })

  it('finds no funder when the wallet paid its own oldest transaction or has no history', async () => {
    expect(await earliestFunder(fakeRpc(['oldest'], { oldest: main }), main)).toBeUndefined()
    expect(await earliestFunder(fakeRpc([], {}), main)).toBeUndefined()
  })

  it('fails instead of guessing when the RPC errors or lost the transaction', async () => {
    await expect(earliestFunder(fakeRpc(['oldest'], { oldest: funder }, true), main)).rejects.toThrow('rate limited')
    await expect(earliestFunder(fakeRpc(['oldest'], { oldest: null }), main)).rejects.toThrow('no transaction oldest')
  })
})
