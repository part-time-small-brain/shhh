import { type Address, type Base58EncodedBytes, getAddressDecoder, getBase16Encoder, getBase58Decoder } from '@solana/kit'
import vectors from '../../../testdata/vectors.json' with { type: 'json' }

const EMPTY_KEY = '11111111111111111111111111111111'

function offsets(fields: (string | number)[][]) {
  const byName = new Map(fields.map(([name, , offset]) => [name, Number(offset)]))
  return (name: string) => {
    const offset = byName.get(name)
    if (offset === undefined) throw new Error(`vectors.json has no field ${name}`)
    return offset
  }
}

function reader(data: Uint8Array, account: { discriminator: string; size: number }) {
  const discriminator = getBase16Encoder().encode(account.discriminator)
  if (data.length !== account.size || discriminator.some((byte, i) => data[i] !== byte)) {
    throw new Error('not a pool program account of this type')
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  return {
    u8: (at: number) => view.getUint8(at),
    u16: (at: number) => view.getUint16(at, true),
    u32: (at: number) => view.getUint32(at, true),
    i64: (at: number) => view.getBigInt64(at, true),
    u64: (at: number) => view.getBigUint64(at, true),
    pubkey: (at: number): Address => getAddressDecoder().decode(data.subarray(at, at + 32)),
    text: (at: number, length: number) => new TextDecoder().decode(data.subarray(at, at + length)).replace(/\0+$/, ''),
  }
}

export type Position = { marketIndex: number; baseLots: bigint; virtualQuoteLots: bigint; fundingSnapshot: bigint }

function decodePosition(read: ReturnType<typeof reader>, base: number): Position {
  const field = offsets(vectors.accounts.Position.fields)
  return {
    marketIndex: read.u8(base + field('market_index')),
    baseLots: read.i64(base + field('base_lots')),
    virtualQuoteLots: read.i64(base + field('virtual_quote_lots')),
    fundingSnapshot: read.i64(base + field('funding_snapshot')),
  }
}

export function decodePool(data: Uint8Array) {
  const read = reader(data, vectors.accounts.Pool)
  const pool = offsets(vectors.accounts.Pool.fields)
  const market = offsets(vectors.accounts.MarketConfig.fields)
  const book = offsets(vectors.accounts.MarketBook.fields)
  const markets = []
  for (let index = 0; index < 8; index++) {
    const base = pool('markets') + index * vectors.accounts.MarketConfig.size
    const phoenixMarket = read.pubkey(base + market('phoenix_market'))
    if (phoenixMarket === EMPTY_KEY) continue
    markets.push({
      index,
      symbol: read.text(base + market('symbol'), 8),
      phoenixMarket,
      assetId: read.u32(base + market('asset_id')),
      tickSize: read.u64(base + market('tick_size')),
      imBps: read.u16(base + market('im_bps')),
      mmBps: read.u16(base + market('mm_bps')),
      liqFeeBps: read.u16(base + market('liq_fee_bps')),
      enabled: read.u8(base + market('enabled')) === 1,
      insurancePosition: decodePosition(
        read,
        pool('books') + index * vectors.accounts.MarketBook.size + book('insurance'),
      ),
    })
  }
  return {
    version: read.u8(pool('version')),
    paused: read.u8(pool('paused')) === 1,
    admin: read.pubkey(pool('admin')),
    phoenixTrader: read.pubkey(pool('phoenix_trader')),
    insurance: read.i64(pool('insurance')),
    totalCollateral: read.i64(pool('total_collateral')),
    protocolFees: read.i64(pool('protocol_fees')),
    phoenixCollateral: read.i64(pool('phoenix_collateral')),
    userCap: read.u64(pool('user_cap')),
    poolCap: read.u64(pool('pool_cap')),
    feeBps: read.u16(pool('fee_bps')),
    depositFee: read.u64(pool('deposit_fee')),
    withdrawFee: read.u64(pool('withdraw_fee')),
    orderFee: read.u64(pool('order_fee')),
    chargeRent: read.u8(pool('charge_rent')) !== 0,
    rentReceiver: read.pubkey(pool('rent_receiver')),
    markets,
  }
}

export type Pool = ReturnType<typeof decodePool>

export function decodeUserAccount(data: Uint8Array) {
  const read = reader(data, vectors.accounts.UserAccount)
  const user = offsets(vectors.accounts.UserAccount.fields)
  const positions = []
  for (let slot = 0; slot < 8; slot++) {
    const position = decodePosition(read, user('positions') + slot * vectors.accounts.Position.size)
    if (position.baseLots !== 0n) positions.push(position)
  }
  return {
    version: read.u8(user('version')),
    setupPending: read.u8(user('setup_pending')) !== 0,
    rentPaid: read.u8(user('rent_paid')) !== 0,
    rentPaidWithUsdcAccount: read.u8(user('rent_paid')) === 2,
    createdSlot: read.u64(user('created_slot')),
    owner: read.pubkey(user('owner')),
    collateral: read.i64(user('collateral')),
    positions,
  }
}

export type UserAccount = ReturnType<typeof decodeUserAccount>

export const USER_ACCOUNT_FILTERS = [
  { dataSize: BigInt(vectors.accounts.UserAccount.size) },
  {
    memcmp: {
      offset: 0n,
      bytes: getBase58Decoder().decode(
        getBase16Encoder().encode(vectors.accounts.UserAccount.discriminator),
      ) as Base58EncodedBytes,
      encoding: 'base58',
    },
  },
] as const
