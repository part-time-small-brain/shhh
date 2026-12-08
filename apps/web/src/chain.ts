import {
  ata,
  decodeMarketEntry,
  decodePool,
  decodeUserAccount,
  EMPTY_ACCOUNT_BYTES,
  findMarketEntries,
  type MarketData,
  ORDERBOOK_FEE_BYTES,
  PERP_ASSET_MAP_ENTRY,
  PHOENIX_PROGRAM,
  type PhoenixAccounts,
  type Pool,
  POOL_ERRORS,
  POOL_PROGRAM,
  poolKeys,
  poolTransaction,
  takerFeeMicro,
  USDC_MINT,
  type UserAccount,
  userAccount,
} from '@shhh/sdk'
import { exitRefusal, usdcAccountRefusal } from '@shhh/core'
import { RAIL_META } from '@shhh/rails/meta'
import {
  type Address,
  address,
  createNoopSigner,
  createSolanaRpc,
  getAddressEncoder,
  getBase64EncodedWireTransaction,
  type Instruction,
  partiallySignTransactionMessageWithSigners,
  type Signature,
} from '@solana/kit'
import { ALIAS_RPC_URL, SERVER_URL } from './config.ts'
import { errorText } from './format.ts'
import { answerWithin, RegionBlocked } from './plans.ts'
import type { MainWallet } from './wallet.ts'

export const aliasRpc = createSolanaRpc(ALIAS_RPC_URL)
const LOOKUP_TABLE_PROGRAM = address('AddressLookupTab1e1111111111111111111111111')
const RAIL_LOOKUP_TABLES = Object.values(RAIL_META).flatMap((rail) => rail.lookupTables)
const RAIL_TABLE_AUTHORITIES = Object.values(RAIL_META).flatMap((rail) => (rail.lookupTableAuthority ? [rail.lookupTableAuthority] : []))
const CONFIRM_POLL_MS = 1_000
const SERVER_WAIT_MS = 10_000
export const MAYBE_SENT = 'It may still have gone through: check your balance before trying again'

export const bytes = (data: readonly [string, string]) => Uint8Array.from(atob(data[0]), (char) => char.charCodeAt(0))
export const closesOnlyBy = (tokenAccount: Uint8Array | null | undefined, authority: Address) =>
  [1, 0, 0, 0, ...getAddressEncoder().encode(authority)].every((byte, i) => tokenAccount?.[129 + i] === byte)
export const tokenAmount = (data: Uint8Array) => new DataView(data.buffer, data.byteOffset).getBigUint64(64, true)

export type Snapshot = {
  pool: Pool
  user: UserAccount | null
  markets: Map<number, MarketData>
  aliasUsdc: bigint
  usdcLockedToPool: boolean
  slot: bigint
  lamportsPerByte: bigint
}

export async function json<T>(response: Response): Promise<T> {
  if (!(response.headers.get('content-type') ?? '').includes('application/json')) {
    throw new Error(`server answered ${response.status}`)
  }
  return (await response.json()) as T
}

export async function phoenixAccounts(): Promise<PhoenixAccounts> {
  const response = await fetch(`${SERVER_URL}/phoenix`)
  if (response.status === 451) throw new RegionBlocked()
  const body = await json<Record<keyof PhoenixAccounts, string & string[]> & { error?: string }>(response)
  if (body.error) throw new Error(body.error)
  return {
    globalVault: address(body.globalVault),
    perpAssetMap: address(body.perpAssetMap),
    withdrawQueue: address(body.withdrawQueue),
    globalTraderIndex: body.globalTraderIndex.map(address),
    activeTraderBuffer: body.activeTraderBuffer.map(address),
  }
}

export async function phoenixTakerFeeMicro(orderbook: Address): Promise<number> {
  const { value } = await aliasRpc.getAccountInfo(orderbook, { encoding: 'base64', dataSlice: { offset: 0, length: ORDERBOOK_FEE_BYTES } }).send()
  if (value?.owner !== PHOENIX_PROGRAM) throw new Error('Phoenix orderbook not found')
  return takerFeeMicro(bytes(value.data))
}

export function snapshotReader(alias: Address | undefined, phoenix: PhoenixAccounts) {
  let entries: Promise<Map<Address, number>> | undefined
  let lamportsPerByte: bigint | undefined
  const scan = async (orderbooks: Address[]) => {
    const { value } = await aliasRpc.getAccountInfo(phoenix.perpAssetMap, { encoding: 'base64' }).send()
    if (value?.owner !== PHOENIX_PROGRAM) throw new Error('Phoenix perp asset map not found')
    return findMarketEntries(bytes(value.data), orderbooks)
  }
  return async (): Promise<Snapshot> => {
    const keys = await poolKeys()
    const [poolInfo, userInfo, usdcInfo] = (
      await aliasRpc
        .getMultipleAccounts([keys.pool, ...(alias ? [await userAccount(alias), await ata(alias, USDC_MINT)] : [])], {
          encoding: 'base64',
          commitment: 'confirmed',
        })
        .send()
    ).value
    if (poolInfo?.owner !== POOL_PROGRAM) throw new Error('the pool is not initialized on this cluster')
    const pool = decodePool(bytes(poolInfo.data))
    entries ??= scan(pool.markets.map((market) => market.phoenixMarket)).catch((error: unknown) => {
      entries = undefined
      throw error
    })
    const offsets = await entries
    lamportsPerByte ??= (await aliasRpc.getMinimumBalanceForRentExemption(0n).send()) / EMPTY_ACCOUNT_BYTES
    const markets = new Map<number, MarketData>()
    let slot = 0n
    for (const market of pool.markets) {
      const offset = offsets.get(market.phoenixMarket)
      if (offset === undefined) continue
      const { context, value } = await aliasRpc
        .getAccountInfo(phoenix.perpAssetMap, {
          encoding: 'base64',
          dataSlice: { offset, length: PERP_ASSET_MAP_ENTRY },
          commitment: 'confirmed',
        })
        .send()
      slot = context.slot
      const data = value ? decodeMarketEntry(bytes(value.data)) : undefined
      if (data?.orderbook === market.phoenixMarket) markets.set(market.index, data)
      else entries = undefined
    }
    return {
      pool,
      user: userInfo ? decodeUserAccount(bytes(userInfo.data)) : null,
      markets,
      aliasUsdc: usdcInfo ? tokenAmount(bytes(usdcInfo.data)) : 0n,
      usdcLockedToPool: closesOnlyBy(usdcInfo && bytes(usdcInfo.data), keys.pool),
      slot,
      lamportsPerByte,
    }
  }
}

export async function lookupTables(tables: Address[]): Promise<Record<Address, Address[]>> {
  const { AddressLookupTableAccount } = await import('@solana/web3.js')
  const { value } = await aliasRpc.getMultipleAccounts(tables, { encoding: 'base64' }).send()
  return Object.fromEntries(
    tables.map((table, i) => {
      const account = value[i]
      if (account?.owner !== LOOKUP_TABLE_PROGRAM) throw new Error(`lookup table ${table} not found`)
      const state = AddressLookupTableAccount.deserialize(bytes(account.data))
      const authority = state.authority && address(state.authority.toBase58())
      if (!RAIL_LOOKUP_TABLES.includes(table) && !(authority && RAIL_TABLE_AUTHORITIES.includes(authority))) {
        throw new Error("the private account only loads accounts through the rails' lookup tables")
      }
      return [table, state.addresses.map((key) => address(key.toBase58()))]
    }),
  )
}

export async function assertFreshExit(
  wallet: Address,
  main: MainWallet,
  funder: Address | undefined,
  alias: Address,
  otherAlias: Address,
  paidBy: () => Promise<readonly (Address | undefined)[]>,
): Promise<void> {
  await runningSponsor()
  const links = { main: main.address, alias, otherAlias, mainFunder: funder, seen: [...main.accounts, ...sponsorsRead] }
  const refusal = await exitRefusal(wallet, links)
  if (refusal) throw new Error(`refused: ${refusal}. Exit to a fresh wallet that never touched your main wallet.`)
  for (const payer of await paidBy()) {
    const linked = payer && (await exitRefusal(payer, links))
    if (linked) throw new Error(`refused: that wallet or its USDC account was paid for by an account the exit refuses (${linked}). Fund a fresh wallet some other way.`)
  }
  if ((exitsChecked.get(wallet) ?? alias) !== alias) throw new Error('refused: you already checked that wallet for your other private account, and using it for both would link the two. Use another fresh wallet.')
  exitsChecked.set(wallet, alias)
}

export async function exitUsdcAccount(wallet: Address): Promise<Address> {
  const account = await ata(wallet, USDC_MINT)
  const { value } = await aliasRpc.getMultipleAccounts([wallet, account], { encoding: 'base64', commitment: 'confirmed' }).send()
  const [walletInfo, usdcInfo] = value.map((info) => info && { owner: info.owner, data: bytes(info.data) })
  const refusal = usdcAccountRefusal(wallet, { wallet: walletInfo ?? null, usdc: usdcInfo ?? null })
  if (refusal) throw new Error(refusal)
  return account
}

const exitsChecked = new Map<Address, Address>()
const sponsorsRead = new Set<Address>()
let poolSponsor: Address | undefined

export async function runningSponsor(route = '/sponsor'): Promise<Address | undefined> {
  const body = await answerWithin(
    fetch(`${SERVER_URL}${route}`).then((response) => {
      if (response.status === 451) throw new RegionBlocked()
      return json<{ feePayer?: string | null; error?: string }>(response)
    }),
    SERVER_WAIT_MS,
    'our server',
  )
  if (body.feePayer === null) return undefined
  if (!body.feePayer) throw new Error(body.error ?? 'sponsor unavailable')
  const sponsor = address(body.feePayer)
  sponsorsRead.add(sponsor)
  if (route === '/sponsor') poolSponsor = sponsor
  return sponsor
}

export async function sponsorSigner() {
  const sponsor = poolSponsor ?? (await runningSponsor())
  if (!sponsor) throw new Error('sponsor unavailable')
  return createNoopSigner(sponsor)
}

export async function confirmed(signature: Signature, lastValidBlockHeight: bigint, describe = explain) {
  const read = <T>(answer: Promise<T>) =>
    answer.catch((error: unknown) => {
      throw new Error(`could not confirm ${signature}: ${errorText(error)}. ${MAYBE_SENT}`)
    })
  for (;;) {
    const expired = (await read(aliasRpc.getBlockHeight({ commitment: 'confirmed' }).send())) > lastValidBlockHeight
    const [status] = (await read(aliasRpc.getSignatureStatuses([signature], { searchTransactionHistory: expired }).send())).value
    if (status?.err) throw new Error(describe(JSON.stringify(status.err, (_, v) => (typeof v === 'bigint' ? Number(v) : v))))
    if (status?.confirmationStatus === 'confirmed' || status?.confirmationStatus === 'finalized') return
    if (expired && !status) throw new Error(`transaction ${signature} expired without landing`)
    await new Promise((resolve) => setTimeout(resolve, CONFIRM_POLL_MS))
  }
}

export async function sendSponsored(instructions: Instruction[]): Promise<string> {
  const { value: blockhash } = await aliasRpc.getLatestBlockhash({ commitment: 'confirmed' }).send()
  const message = poolTransaction(await sponsorSigner(), blockhash, instructions)
  const transaction = await partiallySignTransactionMessageWithSigners(message)
  const signature = await postTransaction('/sponsor', getBase64EncodedWireTransaction(transaction), explain)
  await confirmed(signature, blockhash.lastValidBlockHeight)
  return signature
}

export async function postTransaction(route: string, transaction: string, describe: (message: string) => string = String): Promise<Signature> {
  const reply = await fetch(`${SERVER_URL}${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ transaction }),
  })
    .then(async (response) => ({ status: response.status, ...(await json<{ signature?: string; error?: string }>(response)) }))
    .catch((error: unknown) => ({ status: 0, signature: undefined, error: errorText(error) }))
  const { status, signature, error = `server answered ${status}` } = reply
  const notSent = status === 503 || (status >= 400 && status < 500)
  if (!signature) throw new Error(notSent ? describe(error) : `${error}. ${MAYBE_SENT}`)
  return signature as Signature
}

function explain(message: string): string {
  const hex = /custom program error: 0x([0-9a-f]+)/i.exec(message)?.[1]
  const custom = /"Custom":(\d+)/.exec(message)?.[1]
  const code = hex ? Number.parseInt(hex, 16) : custom ? Number(custom) : undefined
  const name = code === undefined ? undefined : POOL_ERRORS[code as keyof typeof POOL_ERRORS]
  return name ? `${name} (code ${code}; ${message.slice(0, 160)})` : message
}
