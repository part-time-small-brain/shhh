import { WasmFactory } from '@lightprotocol/hasher.rs'
import { assertUnlinked, grossFor, walletLinks } from '@nameless/core'
import type { Address, Transaction } from '@solana/kit'
import { type Connection, PublicKey, type VersionedTransaction } from '@solana/web3.js'
import { depositSPL, EncryptionService, getConfig, getUtxosSPL, setLogger, withdrawSPL } from 'privacycash/utils'
import { type RailAdapter, RailError } from './rail.ts'

const USDC = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')
const USDC_UNITS = 1e6

setLogger(() => {})

export const privacyCash: RailAdapter = {
  id: 'privacy-cash',
  hides: { link: true, amount: false },

  async open(owner, { connections, keyBasePath, keepOut, origin, plan }) {
    const encryptionService = new EncryptionService()
    encryptionService.deriveEncryptionKeyFromSignature(await owner.signMessage(noteKeyMessage(origin, owner.address, plan)))
    const ownerLinks = await walletLinks(owner.address)
    const linked = (await Promise.all(keepOut.map(walletLinks))).flat()
    const sdk = {
      lightWasm: await WasmFactory.getInstance(),
      storage: memoryStorage(),
      keyBasePath,
      publicKey: new PublicKey(owner.address),
      connection: connections.recipient,
      encryptionService,
      mintAddress: USDC,
    }

    function utxoAmounts() {
      return beforeSending(async () =>
        (await getUtxosSPL(sdk)).map((utxo) => BigInt(utxo.amount.toString())).sort((a, b) => (b > a ? 1 : -1)),
      )
    }

    function terms() {
      return beforeSending(async () => {
        const rate = await getConfig('withdraw_fee_rate')
        const rent = (await getConfig('rent_fees')).usdc
        const min = (await getConfig('minimum_withdrawal')).usdc
        if (!rent || !min) throw new Error('rail config has no USDC fees')
        return {
          minWithdrawal: BigInt(Math.round(min * USDC_UNITS)),
          fee: (gross: bigint) => BigInt(Math.floor(Number(gross) * rate + USDC_UNITS * rent)),
        }
      })
    }

    return {
      terms,

      async balance() {
        return (await utxoAmounts()).reduce((sum, a) => sum + a, 0n)
      },

      async deposit(amount) {
        const baseUnits = units(amount)
        let hasNotes = false
        const ownerRpc: Connection = Object.assign(Object.create(connections.owner), {
          getMultipleAccountsInfo: async (nullifiers: PublicKey[]) => {
            hasNotes = true
            return nullifiers.map(() => ({}))
          },
        })
        const transactionSigner = async (transaction: VersionedTransaction) => {
          if (hasNotes) throw new RailError('failed', 'this plan already has rail notes; deposit under a new plan')
          const checked = transaction.message.serialize()
          await beforeSending(async () => assertUnlinked(wire(checked), linked, await lookupTables(connections.owner, transaction, linked)))
          const signed = await owner.signTransaction(transaction)
          if (!sameBytes(signed.message.serialize(), checked)) throw new RailError('failed', 'the wallet changed the deposit while signing')
          return signed
        }
        return (await rail(() => depositSPL({ ...sdk, connection: ownerRpc, base_units: baseUnits, transactionSigner }), 'unknown')).tx
      },

      async withdrawTo(to, amount) {
        if (ownerLinks.includes(to)) throw new RailError('failed', 'refusing to send rail funds back to the wallet that deposited them')
        const { fee } = await terms()
        const gross = await beforeSending(async () => grossFor(amount, fee))
        const baseUnits = units(gross)
        // withdrawSPL spends at most the two largest notes and silently sends less if they fall short
        const [first = 0n, second = 0n] = await utxoAmounts()
        if (first + second < gross) throw new RailError('failed', 'the two largest rail notes do not cover this withdrawal')
        const result = await rail(() => withdrawSPL({ ...sdk, base_units: baseUnits, recipient: new PublicKey(to) }), 'refused')
        if (result.isPartial || BigInt(result.base_units) !== amount) {
          throw new RailError('unknown', `rail sent ${result.base_units} instead of ${amount} in ${result.tx}`)
        }
        return result.tx
      },
    }
  },
}

function noteKeyMessage(origin: string, wallet: Address, plan: string): Uint8Array {
  const url = URL.parse(origin)
  if (url?.origin !== origin) throw new Error(`not an origin: ${origin}`)
  if (!/^[\w-]+$/.test(plan)) throw new Error(`bad plan id: ${plan}`)
  return new TextEncoder().encode(
    `${url.host} wants you to sign in with your Solana account:\n${wallet}\n\n` +
      `Unlock the private funding notes for plan ${plan}. This signature is the key to the funds in that plan: anyone who has it can withdraw them. Only sign on ${url.host}.\n\n` +
      `URI: ${origin}\nVersion: 1`,
  )
}

async function beforeSending<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call()
  } catch (error) {
    throw error instanceof RailError ? error : new RailError('failed', error instanceof Error ? error.message : String(error))
  }
}

async function rail<T>(call: () => Promise<T>, refusal: RailError['outcome']): Promise<T> {
  try {
    return await call()
  } catch (error) {
    if (error instanceof RailError) throw error
    const { message = String(error), code } = error as { message?: string; code?: string }
    if (code === 'TRANSACTION_STATUS_UNKNOWN') throw new RailError('unknown', message)
    if (code === 'TRANSACTION_FAILED') throw new RailError('failed', message)
    if (/risk/i.test(message) || message.trim().toLowerCase() === 'service rejected') {
      throw new RailError(refusal, `the rail refused this: ${message}`)
    }
    // privacycash 1.3.3 codes every error raised after a transaction is submitted, so an uncoded one moved nothing
    throw new RailError('failed', message)
  }
}

function units(amount: bigint): number {
  if (amount <= 0n || amount > BigInt(Number.MAX_SAFE_INTEGER)) throw new RailError('failed', `amount out of range: ${amount}`)
  return Number(amount)
}

function wire(messageBytes: Uint8Array): Transaction {
  return { messageBytes, signatures: {} } as unknown as Transaction
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i])
}

async function lookupTables(connection: Connection, transaction: VersionedTransaction, linked: readonly Address[]) {
  const entries = await Promise.all(
    transaction.message.addressTableLookups.map(async ({ accountKey }) => {
      const table = accountKey.toBase58()
      const { value } = await connection.getAddressLookupTable(accountKey)
      if (!value) throw new RailError('failed', `lookup table ${table} not found`)
      const authority = value.state.authority?.toBase58()
      if (authority && linked.includes(authority as Address)) throw new RailError('failed', `lookup table ${table} belongs to linked address ${authority}`)
      return [table, value.state.addresses.map((a) => a.toBase58())]
    }),
  )
  return Object.fromEntries(entries) as Record<Address, Address[]>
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
