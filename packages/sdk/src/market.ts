import { type Address, getAddressDecoder } from '@solana/kit'
import type { Pool, Position, UserAccount } from './accounts.ts'

export const PERP_ASSET_MAP_FIRST_ENTRY = 64
export const PERP_ASSET_MAP_ENTRY = 1584
const MARK_SLOT = 16
const MARK_TICKS = 24
const MARKET = 904
const TICK_SIZE = 936
const CUMULATIVE_FUNDING = 1312
const BPS = 10_000n

export type MarketData = { orderbook: Address; markTicks: bigint; markSlot: bigint; tickSize: bigint; cumulativeFunding: bigint }

export function decodeMarketEntry(entry: Uint8Array): MarketData {
  const view = new DataView(entry.buffer, entry.byteOffset, entry.byteLength)
  return {
    orderbook: getAddressDecoder().decode(entry.subarray(MARKET, MARKET + 32)),
    markSlot: view.getBigUint64(MARK_SLOT, true),
    markTicks: view.getBigUint64(MARK_TICKS, true),
    tickSize: view.getBigUint64(TICK_SIZE, true),
    cumulativeFunding: view.getBigInt64(CUMULATIVE_FUNDING, true),
  }
}

export function findMarketEntries(perpAssetMap: Uint8Array, orderbooks: readonly Address[]): Map<Address, number> {
  const found = new Map<Address, number>()
  for (let at = PERP_ASSET_MAP_FIRST_ENTRY; at + PERP_ASSET_MAP_ENTRY <= perpAssetMap.length; at += PERP_ASSET_MAP_ENTRY) {
    const { orderbook } = decodeMarketEntry(perpAssetMap.subarray(at, at + PERP_ASSET_MAP_ENTRY))
    if (orderbooks.includes(orderbook)) found.set(orderbook, at)
  }
  return found
}

export const markOf = (market: MarketData) => market.markTicks * market.tickSize

const requirement = (notional: bigint, bps: number) => (notional * BigInt(bps) + BPS - 1n) / BPS
const abs = (value: bigint) => (value < 0n ? -value : value)

export function fundingPayment(position: Position, cumulativeFunding: bigint): bigint {
  return -(cumulativeFunding - position.fundingSnapshot) * position.baseLots
}

export function unrealizedPnl(position: Position, mark: bigint): bigint {
  return position.baseLots === 0n ? 0n : position.baseLots * mark + position.virtualQuoteLots
}

export type Margin = { equity: bigint; initial: bigint; maintenance: bigint; free: bigint }

export function margin(user: UserAccount, pool: Pool, markets: ReadonlyMap<number, MarketData>): Margin {
  let equity = user.collateral
  let initial = 0n
  let maintenance = 0n
  for (const position of user.positions) {
    const config = pool.markets.find((market) => market.index === position.marketIndex)
    const market = markets.get(position.marketIndex)
    if (!config || !market) throw new Error(`no market data for index ${position.marketIndex}`)
    const mark = markOf(market)
    equity += unrealizedPnl(position, mark) + fundingPayment(position, market.cumulativeFunding)
    initial += requirement(abs(position.baseLots) * mark, config.imBps)
    maintenance += requirement(abs(position.baseLots) * mark, config.mmBps)
  }
  const capped = equity - initial < user.collateral ? equity - initial : user.collateral
  const free = user.positions.length === 0 ? user.collateral : capped
  return { equity, initial, maintenance, free: free < 0n ? 0n : free }
}

export function liquidationMark(
  user: UserAccount,
  pool: Pool,
  markets: ReadonlyMap<number, MarketData>,
  marketIndex: number,
): bigint | undefined {
  const position = user.positions.find((candidate) => candidate.marketIndex === marketIndex)
  const config = pool.markets.find((market) => market.index === marketIndex)
  const market = markets.get(marketIndex)
  if (!position || !config || !market) return undefined
  const others = margin({ ...user, positions: user.positions.filter((other) => other !== position) }, pool, markets)
  const fixed = others.equity - others.maintenance + position.virtualQuoteLots + fundingPayment(position, market.cumulativeFunding)
  const slope = abs(position.baseLots) * BigInt(config.mmBps) - position.baseLots * BPS
  if (slope === 0n) return undefined
  const mark = (fixed * BPS) / slope
  return mark > 0n ? mark : undefined
}

export function usdPerUnit(quoteLotsPerBaseLot: bigint, baseLotsDecimals: number): number {
  return Number(quoteLotsPerBaseLot) * 10 ** (baseLotsDecimals - 6)
}
