import {
  ata,
  decodeMarketEntry,
  decodePool,
  decodeUserAccount,
  findMarketEntries,
  type MarketData,
  PERP_ASSET_MAP_ENTRY,
  PHOENIX_PROGRAM,
  type PhoenixAccounts,
  type Pool,
  POOL_ERRORS,
  POOL_PROGRAM,
  poolKeys,
  poolTransaction,
  USDC_MINT,
  type UserAccount,
  userAccount,
} from '@nameless/sdk'
import {
  type Address,
  address,
  createNoopSigner,
  createSolanaRpc,
  getAddressDecoder,
  getAddressEncoder,
  getBase64EncodedWireTransaction,
  type Instruction,
  partiallySignTransactionMessageWithSigners,
  type Signature,
} from '@solana/kit'
import { ALIAS_RPC_URL, SERVER_URL } from './config.ts'

const rpc = createSolanaRpc(ALIAS_RPC_URL)
export { rpc as aliasRpc }
const TOKEN_PROGRAM = address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')
const LOOKUP_TABLE_PROGRAM = address('AddressLookupTab1e1111111111111111111111111')
// LOOKUP_TABLE_META_SIZE in the address lookup table program
const LOOKUP_TABLE_HEADER = 56
const USDC_BYTES = getAddressEncoder().encode(USDC_MINT)
const CONFIRM_POLL_MS = 1_000

const bytes = (data: readonly [string, string]) => Uint8Array.from(atob(data[0]), (char) => char.charCodeAt(0))
const tokenAmount = (data: Uint8Array) => new DataView(data.buffer, data.byteOffset).getBigUint64(64, true)

export type Snapshot = {
  pool: Pool
  user: UserAccount | null
  markets: Map<number, MarketData>
  aliasUsdc: bigint
  slot: bigint
}

async function json<T>(response: Response): Promise<T> {
  if (!(response.headers.get('content-type') ?? '').includes('application/json')) {
    throw new Error(`server answered ${response.status}`)
  }
  return (await response.json()) as T
}

export async function phoenixAccounts(): Promise<PhoenixAccounts> {
  const body = await json<Record<keyof PhoenixAccounts, string & string[]> & { error?: string }>(
    await fetch(`${SERVER_URL}/phoenix`),
  )
  if (body.error) throw new Error(body.error)
  return {
    globalVault: address(body.globalVault),
    perpAssetMap: address(body.perpAssetMap),
    withdrawQueue: address(body.withdrawQueue),
    globalTraderIndex: body.globalTraderIndex.map(address),
    activeTraderBuffer: body.activeTraderBuffer.map(address),
  }
}

export function snapshotReader(alias: Address, phoenix: PhoenixAccounts) {
  let entries: Promise<Map<Address, number>> | undefined
  const scan = async (orderbooks: Address[]) => {
    const { value } = await rpc.getAccountInfo(phoenix.perpAssetMap, { encoding: 'base64' }).send()
    if (value?.owner !== PHOENIX_PROGRAM) throw new Error('Phoenix perp asset map not found')
    return findMarketEntries(bytes(value.data), orderbooks)
  }
  return async (): Promise<Snapshot> => {
    const keys = await poolKeys()
    const [poolInfo, userInfo, usdcInfo] = (
      await rpc
        .getMultipleAccounts([keys.pool, await userAccount(alias), await ata(alias, USDC_MINT)], {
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
    const markets = new Map<number, MarketData>()
    let slot = 0n
    for (const market of pool.markets) {
      const offset = offsets.get(market.phoenixMarket)
      if (offset === undefined) continue
      const { context, value } = await rpc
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
      slot,
    }
  }
}

export function lookupTableAddresses(data: Uint8Array): Address[] {
  const decoder = getAddressDecoder()
  const addresses: Address[] = []
  for (let at = LOOKUP_TABLE_HEADER; at + 32 <= data.length; at += 32) addresses.push(decoder.decode(data.subarray(at, at + 32)))
  return addresses
}

export async function lookupTables(tables: Address[]): Promise<Record<Address, Address[]>> {
  const entries = await Promise.all(
    tables.map(async (table) => {
      const { value } = await rpc.getAccountInfo(table, { encoding: 'base64' }).send()
      if (value?.owner !== LOOKUP_TABLE_PROGRAM) throw new Error(`lookup table ${table} not found`)
      return [table, lookupTableAddresses(bytes(value.data))] as const
    }),
  )
  return Object.fromEntries(entries) as Record<Address, Address[]>
}

export async function aliasBalances(alias: Address): Promise<{ lamports: bigint; usdc: bigint }> {
  const [lamports, usdc] = await Promise.all([
    rpc.getBalance(alias).send(),
    ata(alias, USDC_MINT).then((account) => rpc.getAccountInfo(account, { encoding: 'base64' }).send()),
  ])
  return { lamports: lamports.value, usdc: usdc.value ? tokenAmount(bytes(usdc.value.data)) : 0n }
}

export async function isUsdcAccount(account: Address): Promise<boolean> {
  const { value } = await rpc.getAccountInfo(account, { encoding: 'base64' }).send()
  return value?.owner === TOKEN_PROGRAM && bytes(value.data).subarray(0, 32).every((byte, i) => byte === USDC_BYTES[i])
}

let feePayer: Promise<Address> | undefined

function sponsor(): Promise<Address> {
  feePayer ??= fetch(`${SERVER_URL}/sponsor`)
    .then((response) => json<{ feePayer?: string; error?: string }>(response))
    .then((body) => {
      if (!body.feePayer) throw new Error(body.error ?? 'sponsor unavailable')
      return address(body.feePayer)
    })
    .catch((error: unknown) => {
      feePayer = undefined
      throw error
    })
  return feePayer
}

export async function sponsorSigner() {
  return createNoopSigner(await sponsor())
}

async function confirmed(signature: Signature, lastValidBlockHeight: bigint) {
  for (;;) {
    const [status] = (await rpc.getSignatureStatuses([signature]).send()).value
    if (status?.err) throw new Error(explain(JSON.stringify(status.err, (_, v) => (typeof v === 'bigint' ? Number(v) : v))))
    if (status?.confirmationStatus === 'confirmed' || status?.confirmationStatus === 'finalized') return
    if ((await rpc.getBlockHeight({ commitment: 'confirmed' }).send()) > lastValidBlockHeight) {
      throw new Error(`transaction ${signature} expired without landing`)
    }
    await new Promise((resolve) => setTimeout(resolve, CONFIRM_POLL_MS))
  }
}

export async function sendSponsored(instructions: Instruction[]): Promise<string> {
  const { value: blockhash } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send()
  const message = poolTransaction(createNoopSigner(await sponsor()), blockhash, instructions)
  const transaction = await partiallySignTransactionMessageWithSigners(message)
  const response = await fetch(`${SERVER_URL}/sponsor`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ transaction: getBase64EncodedWireTransaction(transaction) }),
  })
  const body = await json<{ signature?: string; error?: string }>(response)
  if (!body.signature) throw new Error(explain(body.error ?? `sponsor answered ${response.status}`))
  await confirmed(body.signature as Signature, blockhash.lastValidBlockHeight)
  return body.signature
}

function explain(message: string): string {
  const hex = /custom program error: 0x([0-9a-f]+)/i.exec(message)?.[1]
  const custom = /"Custom":(\d+)/.exec(message)?.[1]
  const code = hex ? Number.parseInt(hex, 16) : custom ? Number(custom) : undefined
  const name = code === undefined ? undefined : POOL_ERRORS[code as keyof typeof POOL_ERRORS]
  return name ? `${name} (code ${code}; ${message.slice(0, 160)})` : message
}
