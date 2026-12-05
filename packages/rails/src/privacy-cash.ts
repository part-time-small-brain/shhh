import { WasmFactory } from '@lightprotocol/hasher.rs'
import { assertUnlinked, grossFor, signDeterministic, walletLinks } from '@nameless/core'
import { type Address, getBase58Decoder, type Transaction } from '@solana/kit'
import { type BlockhashWithExpiryBlockHeight, type Connection, PublicKey, type VersionedTransaction } from '@solana/web3.js'
import { deposit, depositSPL, EncryptionService, getConfig, getUtxos, getUtxosSPL, setLogger, withdraw, withdrawSPL } from 'privacycash/utils'
import { type RailAdapter, RailError, type RailToken } from './rail.ts'

const USDC = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')
const RAIL_LOOKUP_TABLE = 'HEN49U2ySJ85Vc78qprSW9y6mFDhs1NczRxyppNHjofe'
const RPC_TIMEOUT_MS = 10_000
const RPC_ATTEMPTS = 3
const INDEXING_MS = 60_000
const POLL_MS = 3_000

setLogger(() => {})

type Sdk = Omit<Parameters<typeof getUtxosSPL>[0], 'mintAddress'> & Pick<Parameters<typeof depositSPL>[0], 'keyBasePath' | 'lightWasm'>
type Signer = Parameters<typeof depositSPL>[0]['transactionSigner']

const TOKENS: Record<
  RailToken,
  {
    units: number
    fees(): Promise<{ rent: number | undefined; min: number | undefined }>
    notes(sdk: Sdk): ReturnType<typeof getUtxos>
    deposit(sdk: Sdk, units: number, transactionSigner: Signer): Promise<{ tx: string }>
    withdraw(sdk: Sdk, units: number, recipient: PublicKey): Promise<{ isPartial: boolean; tx: string; received: number; indexingPending: boolean }>
  }
> = {
  USDC: {
    units: 1e6,
    fees: async () => ({ rent: (await getConfig('rent_fees')).usdc, min: (await getConfig('minimum_withdrawal')).usdc }),
    notes: (sdk) => getUtxosSPL({ ...sdk, mintAddress: USDC }),
    deposit: (sdk, units, transactionSigner) => depositSPL({ ...sdk, mintAddress: USDC, base_units: units, transactionSigner }),
    withdraw: async (sdk, units, recipient) => {
      const result = await withdrawSPL({ ...sdk, mintAddress: USDC, base_units: units, recipient })
      return { ...result, received: result.base_units }
    },
  },
  SOL: {
    units: 1e9,
    // the SDK charges SOL withdrawals withdraw_rent_fee, not rent_fees.sol
    fees: async () => ({ rent: await getConfig('withdraw_rent_fee'), min: (await getConfig('minimum_withdrawal')).sol }),
    notes: (sdk) => getUtxos(sdk),
    deposit: (sdk, units, transactionSigner) => deposit({ ...sdk, amount_in_lamports: units, transactionSigner }),
    withdraw: async (sdk, units, recipient) => {
      const result = await withdraw({ ...sdk, amount_in_lamports: units, recipient })
      return { ...result, received: result.amount_in_lamports }
    },
  },
}

export const privacyCash: RailAdapter = {
  id: 'privacy-cash',
  hides: { link: true, amount: false },

  async open(owner, { connections, keyBasePath, keepOut, origin, plan, token }) {
    const asset = TOKENS[token]
    if (new URL(connections.owner.rpcEndpoint).host === new URL(connections.recipient.rpcEndpoint).host) {
      throw new Error('the owner and recipient must use different RPC providers')
    }
    if (!keepOut.length) throw new Error('keepOut is empty: name the accounts the deposit must not touch')
    const encryptionService = new EncryptionService()
    encryptionService.deriveEncryptionKeyFromSignature(await signDeterministic(owner, noteKeyMessage(origin, owner.address, plan)))
    const ownerLinks = await walletLinks(owner.address)
    const linked = (await Promise.all(keepOut.map(walletLinks))).flat()
    const notes = noteReader(connections.recipient, (nullifiers) => capped(() => connections.recipient.getMultipleAccountsInfo(nullifiers)))
    const sdk = {
      lightWasm: await WasmFactory.getInstance(),
      storage: notes.storage,
      keyBasePath,
      publicKey: new PublicKey(owner.address),
      connection: notes.connection,
      encryptionService,
    }

    let queue: Promise<unknown> = Promise.resolve()
    function serial<T>(call: () => Promise<T>): Promise<T> {
      const next = queue.then(call, call)
      queue = next.catch(() => {})
      return next
    }

    function utxoAmounts() {
      return beforeSending(async () =>
        (await serial(() => asset.notes(sdk))).map((utxo) => BigInt(utxo.amount.toString())).sort((a, b) => (b > a ? 1 : -1)),
      )
    }

    async function balance() {
      return total(await utxoAmounts())
    }

    async function indexed(expected: bigint, tx: string) {
      const until = Date.now() + INDEXING_MS
      while (Date.now() < until) {
        if ((await balance().catch(() => undefined)) === expected) return
        await new Promise((resolve) => setTimeout(resolve, POLL_MS))
      }
      throw new RailError('unknown', `the rail has not indexed ${tx} yet`, tx)
    }

    function terms() {
      return beforeSending(async () => {
        const rate = await getConfig('withdraw_fee_rate')
        const { rent, min } = await asset.fees()
        if (!rent || !min) throw new Error(`rail config has no ${token} fees`)
        return {
          minWithdrawal: BigInt(Math.round(min * asset.units)),
          fee: (gross: bigint) => BigInt(Math.floor(Number(gross) * rate + asset.units * rent)),
        }
      })
    }

    return {
      terms,
      balance,

      async deposit(amount, onSigned) {
        const baseUnits = units(amount)
        const fresh = noteReader(connections.owner, async () => {
          throw new RailError('failed', 'this plan already has rail notes; deposit under a new plan')
        })
        let latest: BlockhashWithExpiryBlockHeight | undefined
        const ownerRpc: Connection = Object.assign(fresh.connection, {
          getLatestBlockhash: async () => (latest = await connections.owner.getLatestBlockhash()),
        })
        const transactionSigner = async (transaction: VersionedTransaction) => {
          if (!latest || transaction.message.recentBlockhash !== latest.blockhash) throw new RailError('failed', 'the deposit uses a blockhash the adapter did not fetch')
          const { lastValidBlockHeight } = latest
          const checked = transaction.message.serialize()
          await beforeSending(async () => assertUnlinked(wire(checked), linked, await lookupTables(connections.owner, transaction)))
          const signed = await owner.signTransaction(transaction)
          if (!sameBytes(signed.message.serialize(), checked)) throw new RailError('failed', 'the wallet changed the deposit while signing')
          await beforeSending(() => onSigned({ signature: getBase58Decoder().decode(signed.signatures[0]!), lastValidBlockHeight }))
          return signed
        }
        const result = await rail(
          () => serial(() => asset.deposit({ ...sdk, storage: fresh.storage, connection: ownerRpc }, baseUnits, transactionSigner)),
          'unknown',
        )
        return result.tx
      },

      async withdrawTo(to, amount) {
        if (ownerLinks.includes(to)) throw new RailError('failed', 'refusing to send rail funds back to the wallet that deposited them')
        const { fee } = await terms()
        const gross = await beforeSending(async () => grossFor(amount, fee))
        const baseUnits = units(gross)
        const amounts = await utxoAmounts()
        // withdrawSPL spends at most the two largest notes and silently sends less if they fall short
        const [first = 0n, second = 0n] = amounts
        if (first + second < gross) throw new RailError('failed', 'the two largest rail notes do not cover this withdrawal')
        const result = await rail(() => serial(() => asset.withdraw(sdk, baseUnits, new PublicKey(to))), 'refused')
        if (result.isPartial || BigInt(result.received) !== amount) {
          throw new RailError('unknown', `rail sent ${result.received} instead of ${amount} in ${result.tx}`, result.tx)
        }
        if (result.indexingPending) await indexed(total(amounts) - gross, result.tx)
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

function noteReader(connection: Connection, spent: (nullifiers: PublicKey[]) => Promise<unknown[]>) {
  let lookupFailure: unknown
  const storage = memoryStorage(() => {
    if (lookupFailure === undefined) return
    const error = lookupFailure
    lookupFailure = undefined
    storage.clear()
    throw error
  })
  return {
    connection: Object.assign(Object.create(connection), {
      getMultipleAccountsInfo: async (nullifiers: PublicKey[]) => {
        try {
          return await spent(nullifiers)
        } catch (error) {
          lookupFailure = error
          return nullifiers.map(() => ({}))
        }
      },
    }) as Connection,
    storage,
  }
}

async function capped<T>(call: () => Promise<T>): Promise<T> {
  let last: unknown
  for (let attempt = 0; attempt < RPC_ATTEMPTS; attempt++) {
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('timed out')), RPC_TIMEOUT_MS)))
    try {
      return await Promise.race([call(), timeout])
    } catch (error) {
      last = error
    } finally {
      clearTimeout(timer)
    }
  }
  throw new RailError('failed', `the recipient RPC did not answer: ${last instanceof Error ? last.message : String(last)}`)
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
    const { message = String(error), code, signature } = error as { message?: string; code?: string; signature?: string }
    if (code === 'TRANSACTION_STATUS_UNKNOWN') throw new RailError('unknown', message, signature)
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

function total(amounts: bigint[]): bigint {
  return amounts.reduce((sum, a) => sum + a, 0n)
}

function wire(messageBytes: Uint8Array): Transaction {
  return { messageBytes, signatures: {} } as unknown as Transaction
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i])
}

async function lookupTables(connection: Connection, transaction: VersionedTransaction) {
  const entries = await Promise.all(
    transaction.message.addressTableLookups.map(async ({ accountKey }) => {
      const table = accountKey.toBase58()
      if (table !== RAIL_LOOKUP_TABLE) throw new RailError('failed', `the deposit loads lookup table ${table}, not the rail's`)
      const { value } = await connection.getAddressLookupTable(accountKey)
      if (!value) throw new RailError('failed', `lookup table ${table} not found`)
      return [table, value.state.addresses.map((a) => a.toBase58())]
    }),
  )
  return Object.fromEntries(entries) as Record<Address, Address[]>
}

function memoryStorage(beforeWrite: () => void): Storage {
  const items = new Map<string, string>()
  return {
    get length() {
      return items.size
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(key) ?? null,
    key: (index) => [...items.keys()][index] ?? null,
    removeItem: (key) => void items.delete(key),
    setItem: (key, value) => {
      beforeWrite()
      items.set(key, value)
    },
  }
}
