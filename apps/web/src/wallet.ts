import {
  SolanaSignMessage,
  type SolanaSignMessageFeature,
  SolanaSignTransaction,
  type SolanaSignTransactionFeature,
} from '@solana/wallet-standard-features'
import { type Address, address } from '@solana/kit'
import { getWallets } from '@wallet-standard/app'
import type { Wallet } from '@wallet-standard/base'
import { StandardConnect, type StandardConnectFeature } from '@wallet-standard/features'

export type MainWallet = {
  address: Address
  accounts: Address[]
  signsV1Transactions: boolean
  signMessage(message: Uint8Array): Promise<Uint8Array>
  signTransaction(transaction: Uint8Array): Promise<Uint8Array>
}

const usable = (wallet: Wallet) =>
  StandardConnect in wallet.features &&
  SolanaSignMessage in wallet.features &&
  SolanaSignTransaction in wallet.features &&
  wallet.chains.some((chain) => chain === 'solana:mainnet')

export function findWallet(name: string, waitMs: number): Promise<Wallet | undefined> {
  return new Promise((resolve) => {
    let stop: (() => void) | undefined
    const timer = setTimeout(() => done(undefined), waitMs)
    stop = watchWallets((wallets) => {
      const found = wallets.find((wallet) => wallet.name === name)
      if (found) done(found)
    })
    function done(wallet: Wallet | undefined) {
      clearTimeout(timer)
      queueMicrotask(() => stop?.())
      resolve(wallet)
    }
  })
}

export function watchWallets(onChange: (wallets: Wallet[]) => void): () => void {
  const registry = getWallets()
  const update = () => onChange(registry.get().filter(usable))
  update()
  const offRegister = registry.on('register', update)
  const offUnregister = registry.on('unregister', update)
  return () => {
    offRegister()
    offUnregister()
  }
}

export async function connect(wallet: Wallet, silent = false): Promise<MainWallet> {
  const features = wallet.features as StandardConnectFeature & SolanaSignMessageFeature & SolanaSignTransactionFeature
  const { accounts } = await features[StandardConnect].connect(silent ? { silent } : undefined)
  const account = accounts[0]
  if (!account) throw new Error(`${wallet.name} shared no account`)
  return {
    address: address(account.address),
    accounts: accounts.map((shared) => address(shared.address)),
    signsV1Transactions: features[SolanaSignTransaction].supportedTransactionVersions?.includes(1) === true,
    async signMessage(message) {
      const [output] = await features[SolanaSignMessage].signMessage({ account, message })
      if (!output) throw new Error('wallet returned no signature')
      return output.signature
    },
    async signTransaction(transaction) {
      const [output] = await features[SolanaSignTransaction].signTransaction({
        account,
        transaction,
        chain: 'solana:mainnet',
      })
      if (!output) throw new Error('wallet returned no transaction')
      return output.signedTransaction
    },
  }
}
