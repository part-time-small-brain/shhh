import { WasmFactory } from '@lightprotocol/hasher.rs'
import { noteKeyMessage, type RailTerms, signDeterministic, USDC_MINT } from '@shhh/core'
import { type Address, getBase58Decoder } from '@solana/kit'
import { type BlockhashWithExpiryBlockHeight, type Connection, PublicKey, type VersionedTransaction } from '@solana/web3.js'
import { deposit, depositSPL, EncryptionService, getConfig, getUtxos, getUtxosSPL, localstorageKey, setLogger, withdraw, withdrawSPL } from 'privacycash/utils'
import { beforeSending, grossTo, messageOf, openChecks, serializer, signGuarded, untilBalance } from './guarded.ts'
import { RAIL_META } from './meta.ts'
import { type RailAdapter, RailError, type RailToken, ReloadNeeded } from './rail.ts'

const USDC = new PublicKey(USDC_MINT)
const RPC_TIMEOUT_MS = 10_000
const RPC_ATTEMPTS = 3
const POLL_MS = 3_000
const PROGRAM = new PublicKey(RAIL_META['privacy-cash'].programs[0])
const SDK_SCAN_OFFSET_KEY = 'fetch_offset'
const TREE_NEXT_INDEX_AT = 40

setLogger(() => {})

const CONFIG_URL = 'https://api3.privacycash.org/config'
const CONFIG_WAIT_MS = 10_000

type Sdk = Omit<Parameters<typeof getUtxosSPL>[0], 'mintAddress'> & Pick<Parameters<typeof depositSPL>[0], 'keyBasePath' | 'lightWasm'>
type Signer = Parameters<typeof depositSPL>[0]['transactionSigner']

const TOKENS: Record<
  RailToken,
  {
    units: number
    rent(config: Config): number
    min(config: Config): number
    tree: PublicKey
    scanKey(ownerLinks: readonly Address[]): Address
    notes(sdk: Sdk): ReturnType<typeof getUtxos>
    deposit(sdk: Sdk, units: number, transactionSigner: Signer): Promise<{ tx: string }>
    withdraw(sdk: Sdk, units: number, recipient: PublicKey): Promise<{ isPartial: boolean; tx: string; received: number; indexingPending: boolean }>
  }
> = {
  USDC: {
    units: 1e6,
    rent: (config) => config.rent_fees.usdc,
    min: (config) => config.minimum_withdrawal.usdc,
    tree: treeOf(USDC.toBytes()),
    scanKey: ([, usdcAccount]) => usdcAccount!,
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
    rent: (config) => config.withdraw_rent_fee,
    min: (config) => config.minimum_withdrawal.sol,
    tree: treeOf(),
    scanKey: ([wallet]) => wallet!,
    notes: (sdk) => getUtxos(sdk),
    deposit: (sdk, units, transactionSigner) => deposit({ ...sdk, amount_in_lamports: units, transactionSigner }),
    withdraw: async (sdk, units, recipient) => {
      const result = await withdraw({ ...sdk, amount_in_lamports: units, recipient })
      return { ...result, received: result.amount_in_lamports }
    },
  },
}

type Config = { withdraw_fee_rate: number; withdraw_rent_fee: number; rent_fees: { usdc: number }; minimum_withdrawal: { usdc: number; sol: number } }

async function liveConfig(): Promise<Config> {
  const response = await fetch(CONFIG_URL, { cache: 'no-store', signal: AbortSignal.timeout(CONFIG_WAIT_MS) })
  const config = (await response.json()) as Partial<Config>
  const numbers = [config.withdraw_fee_rate, config.withdraw_rent_fee, config.rent_fees?.usdc, config.minimum_withdrawal?.usdc, config.minimum_withdrawal?.sol]
  if (!response.ok || !numbers.every((value) => typeof value === 'number' && value > 0)) throw new Error('rail config has no fees')
  return config as Config
}

function termsOf(config: Config, token: RailToken): RailTerms {
  const { units, rent, min } = TOKENS[token]
  return {
    minWithdrawal: BigInt(Math.round(min(config) * units)),
    fee: (gross) => BigInt(Math.floor(Number(gross) * config.withdraw_fee_rate + units * rent(config))),
  }
}

async function assertSdkFees(live: Config, token: RailToken) {
  for (const key of token === 'SOL' ? (['withdraw_fee_rate', 'withdraw_rent_fee'] as const) : (['withdraw_fee_rate'] as const)) {
    if ((await getConfig(key)) !== live[key]) throw new ReloadNeeded('Privacy Cash changed its fees: reload this page to continue')
  }
}

const oneFeeAtATime = serializer()

// The SDK reads its config once per page load, but the USDC fee follows the SOL price
async function setSdkUsdcFee(live: Config) {
  const fees = await getConfig('rent_fees')
  fees.usdc = live.rent_fees.usdc
}

export const privacyCash: RailAdapter = {
  id: 'privacy-cash',
  name: RAIL_META['privacy-cash'].name,
  hides: { link: true, amount: false },
  terms: (_, token) => beforeSending(async () => termsOf(await liveConfig(), token)),

  async open(owner, options) {
    const { connections, keyBasePath, origin, plan, token } = options
    const asset = TOKENS[token]
    const { ownerLinks, linked } = await openChecks(owner.address, options)
    const encryptionService = new EncryptionService()
    encryptionService.deriveEncryptionKeyFromSignature(await signDeterministic(owner, noteKeyMessage(origin, owner.address, plan)))
    const notes = noteReader(connections.recipient, (nullifiers) => capped(() => connections.recipient.getMultipleAccountsInfo(nullifiers)))
    const sdk = {
      lightWasm: await WasmFactory.getInstance(),
      storage: notes.storage,
      keyBasePath,
      publicKey: new PublicKey(owner.address),
      connection: notes.connection,
      encryptionService,
    }

    const serial = serializer()

    function utxoAmounts() {
      return beforeSending(async () =>
        (await serial(() => asset.notes(sdk))).map((utxo) => BigInt(utxo.amount.toString())).sort((a, b) => (b > a ? 1 : -1)),
      )
    }

    async function balance() {
      return total(await utxoAmounts())
    }

    const checkedConfig = () =>
      beforeSending(async () => {
        const live = await liveConfig()
        await assertSdkFees(live, token)
        return live
      })

    return {
      terms: async () => termsOf(await checkedConfig(), token),
      balance,

      async deposit(amount, onSigned, _route, firstTry) {
        await checkedConfig()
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
          const signed = await signGuarded(owner, transaction, { connection: connections.owner, linked, tables: RAIL_META['privacy-cash'] })
          await beforeSending(() => onSigned({ signature: getBase58Decoder().decode(signed.signatures[0]!), lastValidBlockHeight }))
          return signed
        }
        const result = await rail(
          () =>
            serial(async () => {
              if (firstTry) await scanFromTreeSize(fresh.storage, connections.owner, asset.tree, asset.scanKey(ownerLinks))
              return asset.deposit({ ...sdk, storage: fresh.storage, connection: ownerRpc }, baseUnits, transactionSigner)
            }),
          'unknown',
        )
        return result.tx
      },

      async withdrawTo(to, amount) {
        const live = await checkedConfig()
        const gross = await grossTo(to, amount, ownerLinks, async () => termsOf(live, token))
        const baseUnits = units(gross)
        const amounts = await utxoAmounts()
        // withdrawSPL spends at most the two largest notes and silently sends less if they fall short
        const [first = 0n, second = 0n] = amounts
        if (first + second < gross) throw new RailError('failed', 'the two largest rail notes do not cover this withdrawal')
        const result = await oneFeeAtATime(async () => {
          await setSdkUsdcFee(live)
          return rail(() => serial(() => asset.withdraw(sdk, baseUnits, new PublicKey(to))), 'refused')
        })
        if (result.isPartial || BigInt(result.received) !== amount) {
          throw new RailError('unknown', `rail sent ${result.received} instead of ${amount} in ${result.tx}`, result.tx)
        }
        if (result.indexingPending) await untilBalance(balance, total(amounts) - gross, result.tx, POLL_MS)
        return result.tx
      },
    }
  },
}

function treeOf(...seeds: Uint8Array[]): PublicKey {
  return PublicKey.findProgramAddressSync([new TextEncoder().encode('merkle_tree'), ...seeds], PROGRAM)[0]
}

async function scanFromTreeSize(storage: Storage, rpc: Connection, tree: PublicKey, scanKey: Address) {
  const account = await rpc.getAccountInfo(tree, 'finalized')
  if (!account) throw new RailError('failed', `the rail tree ${tree.toBase58()} was not found`)
  const size = new DataView(account.data.buffer, account.data.byteOffset).getBigUint64(TREE_NEXT_INDEX_AT, true)
  storage.setItem(SDK_SCAN_OFFSET_KEY + localstorageKey(new PublicKey(scanKey)), size.toString())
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
  throw new RailError('failed', `the recipient RPC did not answer: ${messageOf(last)}`)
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
