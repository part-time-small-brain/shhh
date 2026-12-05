import { SolanaSignMessage, SolanaSignTransaction } from '@solana/wallet-standard-features'
import type { Wallet, WalletAccount } from '@wallet-standard/base'
import { StandardConnect } from '@wallet-standard/features'
import { describe, expect, it, vi } from 'vitest'
import { connect } from './wallet.ts'

const first = '97rSMQUukMDjA7PYErccyx7ZxbHvSDaeXp2ig5BwSrTf'
const second = 'CFupopDymBDnia6zh8vRxY6oKJp8WPaKahv4ooFebyEw'
const account = (address: string) => ({ address }) as WalletAccount

describe('connect', () => {
  it('signs with the first account but exposes every account the wallet shared', async () => {
    const signMessage = vi.fn(async () => [{ signature: new Uint8Array([1]) }])
    const wallet = {
      name: 'Fake',
      features: {
        [StandardConnect]: { connect: async () => ({ accounts: [account(first), account(second)] }) },
        [SolanaSignMessage]: { signMessage },
        [SolanaSignTransaction]: { signTransaction: vi.fn() },
      },
    } as unknown as Wallet
    const main = await connect(wallet)
    expect(main.address).toBe(first)
    expect(main.accounts).toEqual([first, second])
    await main.signMessage(new Uint8Array([2]))
    expect(signMessage).toHaveBeenCalledWith({ account: account(first), message: new Uint8Array([2]) })
  })
})
