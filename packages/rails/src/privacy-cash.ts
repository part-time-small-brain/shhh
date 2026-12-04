import { WasmFactory } from '@lightprotocol/hasher.rs'
import { assertUnlinked, walletLinks } from '@nameless/core'
import type { Address, Transaction } from '@solana/kit'
import { type Connection, PublicKey, type VersionedTransaction } from '@solana/web3.js'
import { depositSPL, EncryptionService, getConfig, getUtxosSPL, withdrawSPL } from 'privacycash/utils'
import { type RailAdapter, RailError } from './rail.ts'

const USDC = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')
const USDC_UNITS = 1e6
const SIGN_IN = new TextEncoder().encode('Privacy Money account sign in')

export const privacyCash: RailAdapter = {
  id: 'privacy-cash',
  hides: { link: true, amount: false },

  async open(owner, { connections, keyBasePath, keepOut }) {
    const encryptionService = new EncryptionService()
    encryptionService.deriveEncryptionKeyFromSignature(await owner.signMessage(SIGN_IN))
    const ownerLinks = await walletLinks(owner.address)
    const sdk = {
      lightWasm: await WasmFactory.getInstance(),
      storage: memoryStorage(),
      keyBasePath,
      publicKey: new PublicKey(owner.address),
      connection: connections.recipient,
      encryptionService,
      mintAddress: USDC,
    }

    async function utxoAmounts() {
      return (await getUtxosSPL(sdk)).map((utxo) => BigInt(utxo.amount.toString())).sort((a, b) => (b > a ? 1 : -1))
    }

    async function terms() {
      const rate = await getConfig('withdraw_fee_rate')
      const rent = (await getConfig('rent_fees')).usdc
      const min = (await getConfig('minimum_withdrawal')).usdc
      if (!rent || !min) throw new Error('rail config has no USDC fees')
      return {
        minWithdrawal: BigInt(Math.round(min * USDC_UNITS)),
        fee: (gross: bigint) => BigInt(Math.floor(Number(gross) * rate + USDC_UNITS * rent)),
      }
    }

    return {
      terms,

      async balance() {
        return (await utxoAmounts()).reduce((sum, a) => sum + a, 0n)
      },

      async deposit(amount) {
        const baseUnits = units(amount)
        const transactionSigner = async (transaction: VersionedTransaction) => {
          assertUnlinked(wire(transaction), keepOut, await lookupTables(connections.owner, transaction))
          return owner.signTransaction(transaction)
        }
        return (await rail(() => depositSPL({ ...sdk, connection: connections.owner, base_units: baseUnits, transactionSigner }))).tx
      },

      async withdrawTo(to, { amount, gross }) {
        if (ownerLinks.includes(to)) throw new RailError('failed', 'refusing to send rail funds back to the wallet that deposited them')
        const baseUnits = units(gross)
        const { fee } = await terms()
        if (gross - fee(gross) !== amount) throw new RailError('failed', 'rail fees changed since this was planned; plan again')
        // withdrawSPL spends at most the two largest notes and silently sends less if they fall short
        const [first = 0n, second = 0n] = await utxoAmounts()
        if (first + second < gross) throw new RailError('failed', 'the two largest rail notes do not cover this withdrawal')
        const result = await rail(() => withdrawSPL({ ...sdk, base_units: baseUnits, recipient: new PublicKey(to) }))
        if (result.isPartial || BigInt(result.base_units) !== amount) {
          throw new RailError('unknown', `rail sent ${result.base_units} instead of ${amount} in ${result.tx}`)
        }
        return result.tx
      },
    }
  },
}

async function rail<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call()
  } catch (error) {
    const { message = String(error), code } = error as { message?: string; code?: string }
    if (code === 'TRANSACTION_STATUS_UNKNOWN') throw new RailError('unknown', message)
    if (code === 'TRANSACTION_FAILED') throw new RailError('failed', message)
    if (/risk/i.test(message) || message.trim().toLowerCase() === 'service rejected') {
      throw new RailError('refused', `the rail refused this: ${message}`)
    }
    // privacycash 1.3.3 codes every error raised after a transaction is submitted, so an uncoded one moved nothing
    throw new RailError('failed', message)
  }
}

function units(amount: bigint): number {
  if (amount <= 0n || amount > BigInt(Number.MAX_SAFE_INTEGER)) throw new RailError('failed', `amount out of range: ${amount}`)
  return Number(amount)
}

function wire(transaction: VersionedTransaction): Transaction {
  return { messageBytes: transaction.message.serialize(), signatures: {} } as unknown as Transaction
}

async function lookupTables(connection: Connection, transaction: VersionedTransaction): Promise<Record<Address, Address[]>> {
  const entries = await Promise.all(
    transaction.message.addressTableLookups.map(async ({ accountKey }) => {
      const { value } = await connection.getAddressLookupTable(accountKey)
      if (!value) throw new Error(`lookup table ${accountKey.toBase58()} not found`)
      return [accountKey.toBase58(), value.state.addresses.map((a) => a.toBase58())]
    }),
  )
  return Object.fromEntries(entries)
}

function memoryStorage(): Storage {
  const items = new Map<string, string>()
  return {
    get length() {
      return items.size
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(key) ?? null,
    key: (index) => [...items.keys()][index] ?? null,
    removeItem: (key) => void items.delete(key),
    setItem: (key, value) => void items.set(key, value),
  }
}
