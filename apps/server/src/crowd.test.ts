import { describe, expect, it } from 'vitest'
import { PRIVACY_CASH_USDC_VAULT, vaultDeposit } from './crowd.ts'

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
