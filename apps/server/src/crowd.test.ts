import { describe, expect, it } from 'vitest'
import type { Clients } from './chain.ts'
import { crowdTracker, PRIVACY_CASH_USDC_VAULT, vaultDeposit } from './crowd.ts'

const balance = (accountIndex: number, amount: string) => ({ accountIndex, uiTokenAmount: { amount } })
const tx = (keys: string[], pre: ReturnType<typeof balance>[], post: ReturnType<typeof balance>[], loaded: string[] = []) => ({
  transaction: { message: { accountKeys: keys } },
  meta: { preTokenBalances: pre, postTokenBalances: post, loadedAddresses: { writable: loaded, readonly: [] } },
})

describe('privacy cash crowd', () => {
  it('reads a deposit as the vault balance increase, including a vault loaded from a lookup table', () => {
    expect(vaultDeposit(tx(['a', PRIVACY_CASH_USDC_VAULT], [balance(1, '100')], [balance(1, '350')]), PRIVACY_CASH_USDC_VAULT)).toBe(250n)
    expect(vaultDeposit(tx(['a', 'b'], [balance(2, '0')], [balance(2, '7')], [PRIVACY_CASH_USDC_VAULT]), PRIVACY_CASH_USDC_VAULT)).toBe(7n)
  })

  it('ignores withdrawals, transactions without the vault and failed metadata', () => {
    expect(vaultDeposit(tx(['a', PRIVACY_CASH_USDC_VAULT], [balance(1, '350')], [balance(1, '100')]), PRIVACY_CASH_USDC_VAULT)).toBeUndefined()
    expect(vaultDeposit(tx(['a', 'b'], [balance(1, '1')], [balance(1, '9')]), PRIVACY_CASH_USDC_VAULT)).toBeUndefined()
    expect(vaultDeposit({ transaction: { message: { accountKeys: [PRIVACY_CASH_USDC_VAULT] } }, meta: null }, PRIVACY_CASH_USDC_VAULT)).toBeUndefined()
  })
})

describe('crowd tracker', () => {
  const rpc = (signatures: { signature: string; blockTime: bigint; err: null }[], read: () => unknown) =>
    ({
      rpc: {
        getSignaturesForAddress: () => ({ send: async () => signatures }),
        getTransaction: () => ({ send: async () => read() }),
      },
    }) as unknown as Clients

  it('has no crowd until a refresh completes, so a failed first read is not served as an empty crowd', async () => {
    const now = Date.now()
    const crowd = crowdTracker(rpc([{ signature: 's', blockTime: BigInt(Math.floor(now / 1_000)), err: null }], () => { throw new Error('rpc down') }), PRIVACY_CASH_USDC_VAULT)
    expect(crowd.deposits()).toBeUndefined()
    await expect(crowd.refresh(now)).rejects.toThrow('rpc down')
    expect(crowd.deposits()).toBeUndefined()
  }, 30_000)

  it('serves an empty crowd once a vault with no deposits in the window was read', async () => {
    const crowd = crowdTracker(rpc([], () => null), PRIVACY_CASH_USDC_VAULT)
    await crowd.refresh()
    expect(crowd.deposits()).toEqual([])
  })
})
