import { address } from '@solana/kit'
import { describe, expect, it, vi } from 'vitest'
import { checkConnect, earliestFunder } from './owner.ts'

const MAIN = address('97rSMQUukMDjA7PYErccyx7ZxbHvSDaeXp2ig5BwSrTf')
const funder = address('CFupopDymBDnia6zh8vRxY6oKJp8WPaKahv4ooFebyEw')
const later = address('9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM')

function fakeRpc(signatures: string[], payers: Record<string, string | null>, failing = false) {
  const rpc = {
    getSignaturesForAddress: vi.fn((_: string, { limit, before }: { limit: number; before?: string }) => ({
      send: async () => {
        if (failing) throw new Error('rate limited')
        const from = before ? signatures.indexOf(before) + 1 : 0
        return signatures.slice(from, from + limit).map((signature) => ({ signature }))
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
    expect(await earliestFunder(rpc, MAIN)).toBe(funder)
    expect(rpc.getSignaturesForAddress).toHaveBeenCalledWith(MAIN, { limit: 1000, commitment: 'confirmed' })
    expect(rpc.getTransaction).toHaveBeenCalledWith('oldest', { encoding: 'json', commitment: 'confirmed', maxSupportedTransactionVersion: 1 })
  })

  it('finds no funder when the wallet paid its own oldest transaction or has no history', async () => {
    expect(await earliestFunder(fakeRpc(['oldest'], { oldest: MAIN }), MAIN)).toBeUndefined()
    expect(await earliestFunder(fakeRpc([], {}), MAIN)).toBeUndefined()
  })

  it('fails instead of guessing when the RPC errors or lost the transaction', async () => {
    await expect(earliestFunder(fakeRpc(['oldest'], { oldest: funder }, true), MAIN)).rejects.toThrow('rate limited')
    await expect(earliestFunder(fakeRpc(['oldest'], { oldest: null }), MAIN)).rejects.toThrow('no transaction oldest')
  })

  it('pages past 1000 signatures to the real oldest transaction, and refuses to guess from 10000 on', async () => {
    const many = [...Array.from({ length: 1000 }, (_, i) => `s${i}`), 'oldest']
    expect(await earliestFunder(fakeRpc(many, { oldest: funder, s999: later }), MAIN)).toBe(funder)
    const tooMany = Array.from({ length: 10_000 }, (_, i) => `s${i}`)
    await expect(earliestFunder(fakeRpc(tooMany, {}), MAIN)).rejects.toThrow('too many to find who funded it')
  })
})

describe('checkConnect', () => {
  const listed = address('42RLPACwZPx3vYYmxSueqsogfynBDqXK298EDsNoyoHi')

  it('refuses a listed wallet or shared account before asking the RPC anything', async () => {
    for (const wallet of [{ address: listed, accounts: [] }, { address: MAIN, accounts: [later, listed] }]) {
      const rpc = fakeRpc(['oldest'], { oldest: funder })
      await expect(checkConnect(rpc, wallet)).rejects.toThrow("OFAC's sanctions list")
      expect(rpc.getSignaturesForAddress).not.toHaveBeenCalled()
    }
  })

  it('refuses a wallet funded by a listed address, and refuses when the funder cannot be looked up', async () => {
    await expect(checkConnect(fakeRpc(['oldest'], { oldest: listed }), { address: MAIN, accounts: [] })).rejects.toThrow("OFAC's sanctions list")
    await expect(checkConnect(fakeRpc(['oldest'], { oldest: funder }, true), { address: MAIN, accounts: [] })).rejects.toThrow("can't finish. Try again.")
    const limited = { ...fakeRpc([], {}), getSignaturesForAddress: () => ({ send: async () => Promise.reject(new Error('too many requests')) }) }
    await expect(checkConnect(limited as never, { address: MAIN, accounts: [] })).rejects.toThrow("can't finish. Try again.")
    const busy = fakeRpc(Array.from({ length: 10_000 }, (_, i) => `s${i}`), {})
    await expect(checkConnect(busy, { address: MAIN, accounts: [] })).rejects.toThrow(/too many to find who funded it\), so the sanctions check can't finish\.$/)
  })

  it('returns the funder for a clean wallet', async () => {
    expect(await checkConnect(fakeRpc(['oldest'], { oldest: funder }), { address: MAIN, accounts: [later] })).toBe(funder)
  })
})
