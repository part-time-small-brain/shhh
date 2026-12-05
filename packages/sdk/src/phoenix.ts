import { address } from '@solana/kit'
import { CANONICAL_MINT, PHOENIX_GLOBAL_CONFIG, PHOENIX_PROGRAM, type PhoenixAccounts, USDC_MINT } from './instructions.ts'

const PHOENIX_SNAPSHOT_URL = 'https://perp-api.phoenix.trade/v1/exchange/snapshot'

type Snapshot = {
  exchange: {
    programId: string
    globalConfig: string
    canonicalMint: string
    usdcMint: string
    globalVault: string
    perpAssetMap: string
    withdrawQueue: string
    globalTraderIndex: string[]
    activeTraderBuffer: string[]
  }
}

export async function loadPhoenixAccounts(): Promise<PhoenixAccounts> {
  const response = await fetch(PHOENIX_SNAPSHOT_URL, { signal: AbortSignal.timeout(10_000) })
  if (!response.ok) throw new Error(`${PHOENIX_SNAPSHOT_URL}: ${response.status}`)
  const { exchange } = (await response.json()) as Snapshot
  if (
    exchange.programId !== PHOENIX_PROGRAM ||
    exchange.globalConfig !== PHOENIX_GLOBAL_CONFIG ||
    exchange.usdcMint !== USDC_MINT ||
    exchange.canonicalMint !== CANONICAL_MINT
  ) {
    throw new Error('Phoenix snapshot does not match the pinned program, config or mints')
  }
  return {
    globalVault: address(exchange.globalVault),
    perpAssetMap: address(exchange.perpAssetMap),
    withdrawQueue: address(exchange.withdrawQueue),
    globalTraderIndex: exchange.globalTraderIndex.map(address),
    activeTraderBuffer: exchange.activeTraderBuffer.map(address),
  }
}
