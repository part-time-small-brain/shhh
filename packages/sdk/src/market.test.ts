import { address, getAddressEncoder } from '@solana/kit'
import { describe, expect, it } from 'vitest'
import type { Pool, Position, UserAccount } from './accounts.ts'
import {
  decodeMarketEntry,
  findMarketEntries,
  liquidationMark,
  type MarketData,
  margin,
  PERP_ASSET_MAP_ENTRY,
  PERP_ASSET_MAP_FIRST_ENTRY,
  usdPerUnit,
} from './market.ts'

const SOL = address('71Si24E4uc3oCaPbPZTozC1ptSNNqygjjebxSmErSsC2')
const BTC = address('AXFz1MuzMUBHi5UKJuK3FDCQ73o3rSzubGU2mPr4LLU7')

function entry(orderbook: string, markTicks: bigint, tickSize: bigint, funding: bigint, slot = 1n) {
  const data = new Uint8Array(PERP_ASSET_MAP_ENTRY)
  const view = new DataView(data.buffer)
  view.setBigUint64(16, slot, true)
  view.setBigUint64(24, markTicks, true)
  data.set(getAddressEncoder().encode(address(orderbook)), 904)
  view.setBigUint64(936, tickSize, true)
  view.setBigInt64(1312, funding, true)
  return data
}

const pool = {
  markets: [
    { index: 0, imBps: 2000, mmBps: 1000 },
    { index: 1, imBps: 2000, mmBps: 1000 },
  ],
} as unknown as Pool
const position = (marketIndex: number, baseLots: bigint, virtualQuoteLots: bigint, fundingSnapshot = 0n): Position => ({
  marketIndex,
  baseLots,
  virtualQuoteLots,
  fundingSnapshot,
})
const user = (collateral: bigint, positions: Position[]): UserAccount => ({ version: 1, owner: SOL, collateral, positions })
const marketAt = (mark: bigint, cumulativeFunding = 0n): MarketData => ({
  orderbook: SOL,
  markTicks: mark,
  markSlot: 1n,
  tickSize: 1n,
  cumulativeFunding,
})

describe('perp asset map', () => {
  it('reads mark, tick size and funding at the offsets the Rust accounts crate uses', () => {
    const map = new Uint8Array(PERP_ASSET_MAP_FIRST_ENTRY + 3 * PERP_ASSET_MAP_ENTRY)
    map.set(entry(BTC, 43_990n, 100n, 76_403n), PERP_ASSET_MAP_FIRST_ENTRY + 2 * PERP_ASSET_MAP_ENTRY)
    map.set(entry(SOL, 5_546n, 100n, -51_707n, 477_610_861n), PERP_ASSET_MAP_FIRST_ENTRY)
    const found = findMarketEntries(map, [SOL, BTC])
    expect([...found]).toEqual([
      [SOL, 64],
      [BTC, 64 + 2 * 1584],
    ])
    expect(decodeMarketEntry(map.subarray(64, 64 + PERP_ASSET_MAP_ENTRY))).toEqual({
      orderbook: SOL,
      markSlot: 477_610_861n,
      markTicks: 5_546n,
      tickSize: 100n,
      cumulativeFunding: -51_707n,
    })
  })

  it('converts quote lots per base lot to dollars per coin', () => {
    expect(usdPerUnit(554_600n, 2)).toBeCloseTo(55.46)
    expect(usdPerUnit(4_399_000n, 4)).toBeCloseTo(43_990)
  })
})

describe('margin like the program', () => {
  it('sums pnl and funding into equity and rounds requirements up per position', () => {
    const account = user(1_000n, [position(0, 10n, -800n, 100n), position(1, -3n, 300n)])
    const result = margin(account, pool, new Map([[0, marketAt(90n, 130n)], [1, marketAt(101n)]]))
    expect(result.equity).toBe(1_000n + 100n - 300n - 3n)
    expect(result.initial).toBe(180n + 61n)
    expect(result.maintenance).toBe(90n + 31n)
    expect(result.free).toBe(1_000n + 100n - 300n - 3n - 241n)
  })

  it('lets a flat account withdraw all collateral and never reports negative free collateral', () => {
    expect(margin(user(500n, []), pool, new Map()).free).toBe(500n)
    expect(margin(user(10n, [position(0, 10n, -1_000n)]), pool, new Map([[0, marketAt(50n)]])).free).toBe(0n)
  })

  it('refuses to price a position without market data instead of treating it as zero', () => {
    expect(() => margin(user(1n, [position(1, 1n, -1n)]), pool, new Map())).toThrow('no market data')
  })
})

describe('liquidation mark', () => {
  const liquidatable = (account: UserAccount, index: number, mark: bigint, others: Map<number, MarketData>) => {
    const markets = new Map(others).set(index, marketAt(mark))
    const { equity, maintenance } = margin(account, pool, markets)
    return equity < maintenance
  }

  it('is the boundary where the program starts to allow liquidation, for longs and shorts with other positions', () => {
    let seed = 7
    const random = (n: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31
      return BigInt(seed % n)
    }
    let checked = 0
    for (let round = 0; round < 300; round++) {
      const entryMark = 1_000n + random(100_000)
      const size = 1n + random(5_000)
      const long = random(2) === 0n
      const base = long ? size : -size
      const collateral = (size * entryMark) / 4n + random(1_000)
      const others = new Map([[1, marketAt(500n + random(500))]])
      const account = user(collateral, [position(0, base, -base * entryMark), position(1, 1n + random(9), -700n)])
      const mark = liquidationMark(account, pool, new Map(others).set(0, marketAt(entryMark)), 0)
      if (mark === undefined) continue
      const safeSide = long ? mark + 2n : mark - 2n
      const unsafeSide = long ? mark - 2n : mark + 2n
      expect(liquidatable(account, 0, safeSide, others), `round ${round}`).toBe(false)
      expect(liquidatable(account, 0, unsafeSide, others), `round ${round}`).toBe(true)
      checked++
    }
    expect(checked).toBeGreaterThan(250)
  })
})
