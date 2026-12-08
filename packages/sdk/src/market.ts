import { type Address, getAddressDecoder } from '@solana/kit'
import vectors from '../../../testdata/vectors.json' with { type: 'json' }
import type { Pool, Position, UserAccount } from './accounts.ts'

export const PERP_ASSET_MAP_FIRST_ENTRY = 64
export const PERP_ASSET_MAP_STRIDE = 1584
export const PERP_ASSET_MAP_ENTRY = 1568
const MAX_MARK_AGE_SLOTS = 150n
const MARK_SLOT = 16
const MARK_TICKS = 24
const MARKET = 904
const TICK_SIZE = 936
const BASE_LOT_DECIMALS = 946
const CUMULATIVE_FUNDING = 1312
const TOMBSTONED = 1482
const VARIANT = 1567
const BPS = 10_000n
const MICRO = 1_000_000n
const ORDERBOOK_DISCRIMINATOR = [0x41, 0x01, 0x28, 0xf1, 0xa6, 0x0e, 0x56, 0xbc]
const TAKER_FEE_MICRO = 96
export const ORDERBOOK_FEE_BYTES = 100

export type MarketData = {
  orderbook: Address
  markTicks: bigint
  markSlot: bigint
  tickSize: bigint
  baseLotDecimals: number
  cumulativeFunding: bigint
}

export function decodeMarketEntry(entry: Uint8Array): MarketData {
  const view = new DataView(entry.buffer, entry.byteOffset, entry.byteLength)
  return {
    orderbook: getAddressDecoder().decode(entry.subarray(MARKET, MARKET + 32)),
    markSlot: view.getBigUint64(MARK_SLOT, true),
    markTicks: view.getBigUint64(MARK_TICKS, true),
    tickSize: view.getBigUint64(TICK_SIZE, true),
    baseLotDecimals: view.getInt8(BASE_LOT_DECIMALS),
    cumulativeFunding: view.getBigInt64(CUMULATIVE_FUNDING, true),
  }
}

export function findMarketEntries(perpAssetMap: Uint8Array, orderbooks: readonly Address[]): Map<Address, number> {
  const found = new Map<Address, number>()
  for (let at = PERP_ASSET_MAP_FIRST_ENTRY; at + PERP_ASSET_MAP_ENTRY <= perpAssetMap.length; at += PERP_ASSET_MAP_STRIDE) {
    if (perpAssetMap[at + TOMBSTONED] !== 0 || perpAssetMap[at + VARIANT] !== 0) continue
    const { orderbook } = decodeMarketEntry(perpAssetMap.subarray(at, at + PERP_ASSET_MAP_ENTRY))
    if (orderbooks.includes(orderbook)) found.set(orderbook, at)
  }
  return found
}

export function takerFeeMicro(header: Uint8Array): number {
  if (header.length < ORDERBOOK_FEE_BYTES || ORDERBOOK_DISCRIMINATOR.some((byte, i) => header[i] !== byte)) {
    throw new Error('not a Phoenix orderbook header')
  }
  return new DataView(header.buffer, header.byteOffset, header.byteLength).getUint32(TAKER_FEE_MICRO, true)
}

export function orderFees(notional: bigint, pool: Pick<Pool, 'feeBps' | 'orderFee'>, takerMicro: number) {
  const taker = (notional * BigInt(takerMicro) + MICRO - 1n) / MICRO
  const protocol = requirement(notional, pool.feeBps)
  return { taker, protocol, flat: pool.orderFee, total: taker + protocol + pool.orderFee }
}

export const markOf = (market: MarketData) => market.markTicks * market.tickSize

export const isStale = (market: MarketData, slot: bigint) =>
  market.markTicks === 0n || slot - market.markSlot > MAX_MARK_AGE_SLOTS

export const requirement = (notional: bigint, bps: number) => (notional * BigInt(bps) + BPS - 1n) / BPS

export function limitTicks(markTicks: bigint, side: 'buy' | 'sell', slippageBps: bigint): bigint {
  const band = (markTicks * slippageBps) / BPS
  if (side === 'buy') return markTicks + band
  return markTicks - band > 1n ? markTicks - band : 1n
}

export function closeOrder(position: Position): { side: 'buy' | 'sell'; baseLots: bigint } {
  return position.baseLots > 0n
    ? { side: 'sell', baseLots: position.baseLots }
    : { side: 'buy', baseLots: -position.baseLots }
}

export const reducesOnly = (heldLots: bigint, side: 'buy' | 'sell', baseLots: bigint) =>
  heldLots !== 0n && heldLots > 0n !== (side === 'buy') && baseLots <= abs(heldLots)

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
  const afterFee = free - pool.withdrawFee
  return { equity, initial, maintenance, free: payable(afterFee < 0n ? 0n : afterFee, pool) }
}

const ACCOUNT_OVERHEAD = 128
const USER_ACCOUNT_BYTES = BigInt(vectors.accounts.UserAccount.size + ACCOUNT_OVERHEAD)
const TOKEN_ACCOUNT_BYTES = BigInt(165 + ACCOUNT_OVERHEAD)
export const EMPTY_ACCOUNT_BYTES = BigInt(ACCOUNT_OVERHEAD)
const CENT = 10_000n

export function rentFee(lamports: bigint, mark: bigint, baseLotDecimals: number): bigint {
  if (mark <= 0n) throw new Error('no SOL price to charge rent at')
  const scale = 10n ** BigInt(Math.abs(baseLotDecimals))
  const [numerator, denominator] =
    baseLotDecimals >= 0 ? [lamports * mark * scale, 1_000_000_000n] : [lamports * mark, 1_000_000_000n * scale]
  const unit = denominator * CENT
  return ((numerator + unit - 1n) / unit + 1n) * CENT
}

export function setupFee(
  pool: Pick<Pool, 'chargeRent'>,
  user: Pick<UserAccount, 'setupPending' | 'rentPaid'> | null,
  sol: MarketData,
  usdcAccountLockedToPool: boolean,
  lamportsPerByte: bigint,
): bigint {
  if (!pool.chargeRent || (user && (!user.setupPending || user.rentPaid))) return 0n
  const lamports = (USER_ACCOUNT_BYTES + (usdcAccountLockedToPool ? TOKEN_ACCOUNT_BYTES : 0n)) * lamportsPerByte
  return rentFee(lamports, markOf(sol), sol.baseLotDecimals)
}

export function depositCredit(amount: bigint, pool: Pick<Pool, 'depositFee'>, setup: bigint): bigint {
  const fee = pool.depositFee + setup
  return amount > fee ? amount - fee : 0n
}

export const ABANDONED_AFTER_SLOTS = BigInt(vectors.abandonedAfterSlots)

export function isAbandoned(user: UserAccount, slot: bigint): boolean {
  return (
    user.setupPending &&
    !user.rentPaid &&
    user.collateral === 0n &&
    user.positions.length === 0 &&
    user.createdSlot > 0n &&
    slot >= user.createdSlot + ABANDONED_AFTER_SLOTS
  )
}

export function closeDestination(pool: Pick<Pool, 'rentReceiver'>, user: Pick<UserAccount, 'owner' | 'rentPaid'>) {
  return user.rentPaid ? user.owner : pool.rentReceiver
}

export function payable(debit: bigint, pool: Pick<Pool, 'insurance' | 'totalCollateral'>): bigint {
  if (pool.insurance >= 0n) return debit
  const backed = pool.totalCollateral + pool.insurance
  return backed <= 0n ? 0n : (debit * backed) / pool.totalCollateral
}

export function afterOrder(user: UserAccount, marketIndex: number, baseLots: bigint, market: MarketData, fees: bigint): UserAccount {
  const held = user.positions.find((position) => position.marketIndex === marketIndex)
  const total = (held?.baseLots ?? 0n) + baseLots
  const virtualQuoteLots = (held?.virtualQuoteLots ?? 0n) - baseLots * markOf(market)
  const funding = held ? fundingPayment(held, market.cumulativeFunding) : 0n
  const others = user.positions.filter((position) => position !== held)
  return {
    ...user,
    collateral: user.collateral + funding - fees + (total === 0n ? virtualQuoteLots : 0n),
    positions: total === 0n ? others : [...others, { marketIndex, baseLots: total, virtualQuoteLots, fundingSnapshot: market.cumulativeFunding }],
  }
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

export function usdPerUnit(quoteLotsPerBaseLot: bigint, baseLotDecimals: number): number {
  return Number(quoteLotsPerBaseLot) * 10 ** (baseLotDecimals - 6)
}
