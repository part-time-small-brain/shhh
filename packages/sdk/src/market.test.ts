import { address, getAddressEncoder } from '@solana/kit'
import { describe, expect, it } from 'vitest'
import vectors from '../../../testdata/vectors.json' with { type: 'json' }
import type { Pool, Position, UserAccount } from './accounts.ts'
import {
  afterOrder,
  decodeMarketEntry,
  findMarketEntries,
  liquidationMark,
  type MarketData,
  ABANDONED_AFTER_SLOTS,
  closeDestination,
  isAbandoned,
  depositCredit,
  rentFee,
  setupFee,
  margin,
  PERP_ASSET_MAP_ENTRY,
  payable,
  PERP_ASSET_MAP_FIRST_ENTRY,
  PERP_ASSET_MAP_STRIDE,
  closeOrder,
  orderFees,
  ORDERBOOK_FEE_BYTES,
  reducesOnly,
  takerFeeMicro,
  isStale,
  limitTicks,
  usdPerUnit,
} from './market.ts'

const SOL = address('71Si24E4uc3oCaPbPZTozC1ptSNNqygjjebxSmErSsC2')
const BTC = address('AXFz1MuzMUBHi5UKJuK3FDCQ73o3rSzubGU2mPr4LLU7')

function entry(orderbook: string, markTicks: bigint, tickSize: bigint, funding: bigint, slot = 1n, decimals = 2) {
  const data = new Uint8Array(PERP_ASSET_MAP_ENTRY)
  const view = new DataView(data.buffer)
  view.setInt8(946, decimals)
  view.setBigUint64(16, slot, true)
  view.setBigUint64(24, markTicks, true)
  data.set(getAddressEncoder().encode(address(orderbook)), 904)
  view.setBigUint64(936, tickSize, true)
  view.setBigInt64(1312, funding, true)
  return data
}

const pool = {
  insurance: 0n,
  totalCollateral: 0n,
  withdrawFee: 0n,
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
const user = (collateral: bigint, positions: Position[], setupPending = false): UserAccount => ({
  version: 1,
  setupPending,
  rentPaid: false,
  rentPaidWithUsdcAccount: false,
  createdSlot: 0n,
  owner: SOL,
  collateral,
  positions,
})
const marketAt = (mark: bigint, cumulativeFunding = 0n): MarketData => ({
  orderbook: SOL,
  markTicks: mark,
  markSlot: 1n,
  tickSize: 1n,
  baseLotDecimals: 2,
  cumulativeFunding,
})

describe('perp asset map', () => {
  it('reads mark, tick size and funding at the offsets the Rust accounts crate uses', () => {
    const map = new Uint8Array(48 + 4 * PERP_ASSET_MAP_STRIDE)
    map.set(entry(BTC, 43_990n, 100n, 76_403n, 1n, 4), PERP_ASSET_MAP_FIRST_ENTRY + 3 * PERP_ASSET_MAP_STRIDE)
    map.set(entry(SOL, 5_546n, 100n, -51_707n, 477_610_861n), PERP_ASSET_MAP_FIRST_ENTRY)
    const tombstoned = entry(BTC, 1n, 1n, 0n)
    tombstoned[1482] = 1
    map.set(tombstoned, PERP_ASSET_MAP_FIRST_ENTRY + PERP_ASSET_MAP_STRIDE)
    const spot = entry(BTC, 1n, 1n, 0n)
    spot[1567] = 1
    map.set(spot, PERP_ASSET_MAP_FIRST_ENTRY + 2 * PERP_ASSET_MAP_STRIDE)
    const found = findMarketEntries(map, [SOL, BTC])
    expect([...found]).toEqual([
      [SOL, 64],
      [BTC, 64 + 3 * 1584],
    ])
    expect(decodeMarketEntry(map.subarray(64, 64 + PERP_ASSET_MAP_ENTRY))).toEqual({
      orderbook: SOL,
      markSlot: 477_610_861n,
      markTicks: 5_546n,
      tickSize: 100n,
      baseLotDecimals: 2,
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

  it('offers only what the program pays out while insurance is negative', () => {
    const deficit = { insurance: -2_000n, totalCollateral: 10_000n }
    expect(payable(1_250n, deficit)).toBe(1_000n)
    expect(payable(1_000n, { insurance: 5n, totalCollateral: 10_000n })).toBe(1_000n)
    expect(payable(1_000n, { insurance: -10_000n, totalCollateral: 10_000n })).toBe(0n)
    for (const free of [1n, 7n, 999n, 1_249n, 1_251n]) {
      const offered = payable(free, deficit)
      const debit = (offered * deficit.totalCollateral + 7_999n) / 8_000n
      expect(debit).toBeLessThanOrEqual(free)
    }
    expect(margin(user(1_250n, []), { ...pool, ...deficit }, new Map()).free).toBe(1_000n)
  })

  it('keeps the withdraw fee out of what a withdrawal can pay, before any shortfall share', () => {
    expect(margin(user(1_000n, []), { ...pool, withdrawFee: 20n }, new Map()).free).toBe(980n)
    expect(margin(user(10n, []), { ...pool, withdrawFee: 20n }, new Map()).free).toBe(0n)
    const deficit = { ...pool, withdrawFee: 20n, insurance: -2_000n, totalCollateral: 10_000n }
    expect(margin(user(1_270n, []), deficit, new Map()).free).toBe(1_000n)
  })

  it('prices rent at the SOL mark like the program, rounded up to the cent plus one cent', () => {
    for (const [lamports, mark, decimals, fee] of vectors.rentFees.cases) {
      expect(rentFee(BigInt(lamports ?? 0), BigInt(mark ?? 0), decimals ?? 0)).toBe(BigInt(fee ?? -1))
    }
  })

  it('charges the setup fee only when rent charging is on and the account has not paid it', () => {
    const sol = { ...marketAt(65_000n), baseLotDecimals: 3 }
    const on = { chargeRent: true }
    expect(setupFee(on, null, sol, false, 6_960n)).toBe(240_000n)
    expect(setupFee(on, { setupPending: true, rentPaid: false }, sol, true, 6_960n)).toBe(rentFee(5_547_120n, 65_000n, 3))
    expect(setupFee(on, null, sol, true, 5_080n)).toBe(rentFee(2_560_320n + 1_488_440n, 65_000n, 3))
    expect(setupFee(on, { setupPending: false, rentPaid: false }, sol, true, 6_960n)).toBe(0n)
    expect(setupFee(on, { setupPending: true, rentPaid: true }, sol, true, 6_960n)).toBe(0n)
    expect(() => rentFee(1n, 0n, 3)).toThrow()
    expect(setupFee({ chargeRent: false }, null, sol, true, 6_960n)).toBe(0n)
    expect(depositCredit(1_000_000n, { depositFee: 10_000n }, 240_000n)).toBe(750_000n)
    expect(depositCredit(250_000n, { depositFee: 10_000n }, 240_000n)).toBe(0n)
  })

  it('treats only empty accounts that never deposited as abandoned, from seven days after opening', () => {
    const fresh = { ...user(0n, [], true), createdSlot: 100n }
    expect(isAbandoned(fresh, 100n + ABANDONED_AFTER_SLOTS - 1n)).toBe(false)
    expect(isAbandoned(fresh, 100n + ABANDONED_AFTER_SLOTS)).toBe(true)
    expect(isAbandoned({ ...fresh, setupPending: false }, 10n ** 12n)).toBe(false)
    expect(isAbandoned({ ...fresh, collateral: 1n }, 10n ** 12n)).toBe(false)
    expect(isAbandoned({ ...fresh, positions: [position(0, 1n, -1n)] }, 10n ** 12n)).toBe(false)
    expect(isAbandoned({ ...fresh, createdSlot: 0n }, 10n ** 12n)).toBe(false)
    expect(isAbandoned({ ...fresh, rentPaid: true }, 10n ** 12n)).toBe(false)
  })

  it('sends rent back to the owner only if the owner paid it', () => {
    const pool = { rentReceiver: BTC }
    expect(closeDestination(pool, { owner: SOL, rentPaid: true })).toBe(SOL)
    expect(closeDestination(pool, { owner: SOL, rentPaid: false })).toBe(BTC)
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

  it('moves with the order being placed: equity drops by the fees alone, and a bigger long liquidates sooner', () => {
    const market = { ...marketAt(1_100n), cumulativeFunding: 3n }
    const markets = new Map([[0, market]])
    const held = user(30_000n, [position(0, 50n, -50_000n)])
    const before = margin(held, pool, markets)
    for (const lots of [100n, -20n, -50n, -120n]) {
      const after = afterOrder(held, 0, lots, market, 7n)
      expect(margin(after, pool, markets).equity, String(lots)).toBe(before.equity - 7n)
      expect(after.positions.map(({ baseLots }) => baseLots)).toEqual(lots === -50n ? [] : [50n + lots])
    }
    expect(liquidationMark(afterOrder(held, 0, 100n, market, 7n), pool, markets, 0)!).toBeGreaterThan(liquidationMark(held, pool, markets, 0)!)
    expect(afterOrder(user(30_000n, []), 0, -5n, market, 0n).positions).toEqual([{ marketIndex: 0, baseLots: -5n, virtualQuoteLots: 5_500n, fundingSnapshot: 3n }])
  })
})

describe('orders the program will accept', () => {
  it('treats a mark older than 150 slots or zero as stale, like the program', () => {
    expect(isStale(marketAt(5n), 151n)).toBe(false)
    expect(isStale(marketAt(5n), 152n)).toBe(true)
    expect(isStale(marketAt(0n), 1n)).toBe(true)
  })

  it('bounds limits around the mark and never sends a zero sell limit', () => {
    expect(limitTicks(5_546n, 'buy', 100n)).toBe(5_601n)
    expect(limitTicks(5_546n, 'sell', 100n)).toBe(5_491n)
    expect(limitTicks(1n, 'sell', 10_000n)).toBe(1n)
    expect(limitTicks(99n, 'buy', 100n)).toBe(99n)
  })

  it('closes with the opposite side and the full size', () => {
    expect(closeOrder(position(0, 25n, -1n))).toEqual({ side: 'sell', baseLots: 25n })
    expect(closeOrder(position(0, -7n, 1n))).toEqual({ side: 'buy', baseLots: 7n })
  })

  it('reduces only against the held side, never past flat and never from flat, like the program', () => {
    expect(reducesOnly(25n, 'sell', 25n)).toBe(true)
    expect(reducesOnly(-7n, 'buy', 3n)).toBe(true)
    expect(reducesOnly(25n, 'buy', 1n)).toBe(false)
    expect(reducesOnly(-7n, 'sell', 1n)).toBe(false)
    expect(reducesOnly(25n, 'sell', 26n)).toBe(false)
    expect(reducesOnly(-7n, 'buy', 8n)).toBe(false)
    expect(reducesOnly(0n, 'sell', 1n)).toBe(false)
  })
})

describe('order fees', () => {
  const realSolHeader = Uint8Array.from(
    atob('QQEo8aYOVrwBAgAAAAAAAHSLjgIAAAAABlaIHAAAAAAAAAAAAAAAAFNPTAAAAAAAAAAAAAAAAABkAAAAAAAAAGwDJAUAAAAABlaIHAAAAAAf6SUAAAAAAOxViBwAAAAAXgEAADIAAADbT6tkBQAAAHvHWjlGAAAAAAAAAAAAAAA='),
    (char) => char.charCodeAt(0),
  )

  it('reads the default taker fee from a mainnet SOL orderbook header and refuses other accounts', () => {
    expect(takerFeeMicro(realSolHeader)).toBe(350)
    expect(takerFeeMicro(realSolHeader.subarray(0, ORDERBOOK_FEE_BYTES))).toBe(350)
    expect(() => takerFeeMicro(realSolHeader.subarray(0, ORDERBOOK_FEE_BYTES - 1))).toThrow('not a Phoenix orderbook header')
    expect(() => takerFeeMicro(entry(SOL, 1n, 1n, 0n))).toThrow('not a Phoenix orderbook header')
  })

  it('rounds the taker and protocol fees up to the next quote lot, per order', () => {
    const pool = { feeBps: 5, orderFee: 10_000n }
    expect(orderFees(1_000_000n, pool, 350)).toEqual({ taker: 350n, protocol: 500n, flat: 10_000n, total: 10_850n })
    expect(orderFees(1_000_001n, pool, 350)).toEqual({ taker: 351n, protocol: 501n, flat: 10_000n, total: 10_852n })
    expect(orderFees(1n, pool, 1)).toEqual({ taker: 1n, protocol: 1n, flat: 10_000n, total: 10_002n })
    expect(orderFees(0n, pool, 350).total).toBe(10_000n)
  })
})
