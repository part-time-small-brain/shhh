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
        [SolanaSignTransaction]: { signTransaction: vi.fn(), supportedTransactionVersions: ['legacy', 0] },
      },
    } as unknown as Wallet
    const main = await connect(wallet)
    expect(main.address).toBe(first)
    expect(main.accounts).toEqual([first, second])
    await main.signMessage(new Uint8Array([2]))
    expect(signMessage).toHaveBeenCalledWith({ account: account(first), message: new Uint8Array([2]) })
  })

  it('says whether the wallet signs version 1 transactions, as it declares them, and still connects one that declares none', async () => {
    const declaring = (versions?: unknown[]) =>
      ({
        name: 'Fake',
        features: {
          [StandardConnect]: { connect: async () => ({ accounts: [account(first)] }) },
          [SolanaSignMessage]: { signMessage: vi.fn() },
          [SolanaSignTransaction]: { signTransaction: vi.fn(), supportedTransactionVersions: versions },
        },
      }) as unknown as Wallet
    expect((await connect(declaring(['legacy', 0]))).signsV1Transactions).toBe(false)
    expect((await connect(declaring(['legacy', 0, 1]))).signsV1Transactions).toBe(true)
    expect((await connect(declaring())).signsV1Transactions).toBe(false)
  })
})

describe('findWallet', () => {
  it('finds a wallet that registered before the lookup, gives up on a missing one, and asks a restore to connect silently', async () => {
    const { getWallets } = await import('@wallet-standard/app')
    const { findWallet } = await import('./wallet.ts')
    const silentConnect = vi.fn(async () => ({ accounts: [account(first)] }))
    const wallet = {
      version: '1.0.0',
      name: 'Kept',
      icon: 'data:image/svg+xml;base64,',
      chains: ['solana:mainnet'],
      accounts: [],
      features: {
        [StandardConnect]: { version: '1.0.0', connect: silentConnect },
        [SolanaSignMessage]: { version: '1.0.0', signMessage: vi.fn() },
        [SolanaSignTransaction]: { version: '1.0.0', signTransaction: vi.fn(), supportedTransactionVersions: [0] },
      },
    } as unknown as Wallet
    getWallets().register(wallet)
    expect(await findWallet('Kept', 1_000)).toBe(wallet)
    expect(await findWallet('Missing', 10)).toBeUndefined()
    await connect(wallet, true)
    expect(silentConnect).toHaveBeenCalledWith({ silent: true })
  })
})
