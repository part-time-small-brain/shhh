import {
  ata,
  decodeMarketEntry,
  decodePool,
  decodeUserAccount,
  findMarketEntries,
  type MarketData,
  PERP_ASSET_MAP_ENTRY,
  type PhoenixAccounts,
  type Pool,
  POOL_ERRORS,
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
  getBase64EncodedWireTransaction,
  type Instruction,
  partiallySignTransactionMessageWithSigners,
} from '@solana/kit'
import { ALIAS_RPC_URL, SERVER_URL } from './config.ts'

export const rpc = createSolanaRpc(ALIAS_RPC_URL)

const bytes = (data: readonly [string, string]) => Uint8Array.from(atob(data[0]), (char) => char.charCodeAt(0))

export type Snapshot = {
  pool: Pool
  user: UserAccount | null
  markets: Map<number, MarketData>
  aliasUsdc: bigint
  slot: bigint
}

export async function phoenixAccounts(): Promise<PhoenixAccounts> {
  const response = await fetch(`${SERVER_URL}/phoenix`)
  if (!response.ok) throw new Error(`server /phoenix answered ${response.status}`)
  const body = (await response.json()) as Record<keyof PhoenixAccounts, string & string[]>
  return {
    globalVault: address(body.globalVault),
    perpAssetMap: address(body.perpAssetMap),
    withdrawQueue: address(body.withdrawQueue),
    globalTraderIndex: body.globalTraderIndex.map(address),
    activeTraderBuffer: body.activeTraderBuffer.map(address),
  }
}

export function snapshotReader(alias: Address, phoenix: PhoenixAccounts) {
  let entries: Map<Address, number> | undefined
  return async (): Promise<Snapshot> => {
    const keys = await poolKeys()
    const [poolInfo, userInfo] = (
      await rpc
        .getMultipleAccounts([keys.pool, await userAccount(alias)], { encoding: 'base64', commitment: 'confirmed' })
        .send()
    ).value
    if (!poolInfo) throw new Error('the pool is not initialized on this cluster')
    const pool = decodePool(bytes(poolInfo.data))
    const orderbooks = pool.markets.map((market) => market.phoenixMarket)
    if (!entries) {
      const { value } = await rpc.getAccountInfo(phoenix.perpAssetMap, { encoding: 'base64' }).send()
      if (!value) throw new Error('Phoenix perp asset map not found')
      entries = findMarketEntries(bytes(value.data), orderbooks)
    }
    const markets = new Map<number, MarketData>()
    for (const market of pool.markets) {
      const offset = entries.get(market.phoenixMarket)
      if (offset === undefined) continue
      const { value } = await rpc
        .getAccountInfo(phoenix.perpAssetMap, {
          encoding: 'base64',
          dataSlice: { offset, length: PERP_ASSET_MAP_ENTRY },
          commitment: 'confirmed',
        })
        .send()
      if (value) markets.set(market.index, decodeMarketEntry(bytes(value.data)))
    }
    const usdc = await rpc
      .getTokenAccountBalance(await ata(alias, USDC_MINT), { commitment: 'confirmed' })
      .send()
      .then(({ value }) => BigInt(value.amount))
      .catch(() => 0n)
    const slot = await rpc.getSlot({ commitment: 'confirmed' }).send()
    return { pool, user: userInfo ? decodeUserAccount(bytes(userInfo.data)) : null, markets, aliasUsdc: usdc, slot }
  }
}

let feePayer: Promise<Address> | undefined

function sponsor(): Promise<Address> {
  feePayer ??= fetch(`${SERVER_URL}/sponsor`)
    .then(async (response) => {
      const body = (await response.json()) as { feePayer?: string; error?: string }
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

export async function sendSponsored(instructions: Instruction[]): Promise<string> {
  const { value: blockhash } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send()
  const message = poolTransaction(createNoopSigner(await sponsor()), blockhash, instructions)
  const transaction = await partiallySignTransactionMessageWithSigners(message)
  const response = await fetch(`${SERVER_URL}/sponsor`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ transaction: getBase64EncodedWireTransaction(transaction) }),
  })
  const body = (await response.json()) as { signature?: string; error?: string }
  if (!body.signature) throw new Error(explain(body.error ?? `sponsor answered ${response.status}`))
  return body.signature
}

export function explain(message: string): string {
  const code = /custom program error: 0x([0-9a-f]+)/i.exec(message)?.[1]
  const name = code ? POOL_ERRORS[Number.parseInt(code, 16) as keyof typeof POOL_ERRORS] : undefined
  return name ? `${name} (${message.slice(0, 120)})` : message
}
