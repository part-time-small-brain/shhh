import { AccountRole, address, createNoopSigner } from '@solana/kit'
import { describe, expect, it } from 'vitest'
import vectors from '../../testdata/vectors.json' with { type: 'json' }
import {
  addMarket,
  ata,
  bps,
  fundInsurance,
  initPool,
  type PhoenixTail,
  poolKeys,
  setCaps,
  setPaused,
  setProtocolFee,
  USDC_MINT,
  usdcAtoms,
} from './instructions.ts'

const phoenix: PhoenixTail = {
  globalVault: address('csZXgw2G58hbiWc9ndxaxrQVYVvqdXgQzYLuznEzHJu'),
  globalTraderIndex: [address('HCrPXLByGqRh2szQi3gj7oRdRVBNi1gccAyn4CQCT3HK')],
  activeTraderBuffer: [address('2U32rSzzrQS3eVmGHsnbw5kcqKF3wQXpHGd3hMq5YJok')],
}
const admin = createNoopSigner(address('CFupopDymBDnia6zh8vRxY6oKJp8WPaKahv4ooFebyEw'))
const hex = (data: ArrayLike<number> | undefined) => Buffer.from(Uint8Array.from(data ?? [])).toString('hex')
const { READONLY, WRITABLE, READONLY_SIGNER, WRITABLE_SIGNER } = AccountRole

describe('admin instructions', () => {
  it('derives the pool and its Phoenix trader', async () => {
    const keys = await poolKeys()
    expect(keys.pool).toBe(vectors.pdas.pool.address)
    expect(keys.trader).toBe('3HY4tyD9YRMXqX5ykRsJ9gTYUtG3rxv6ZwDfB5KNqZdx')
  })

  it('encodes init_pool caps as little-endian u64 and lets the admin pay rent', async () => {
    const ix = initPool(admin, await poolKeys(), 50_000_000n, 500_000_000n)
    expect(hex(ix.data)).toBe(`${vectors.discriminators.init_pool}80f0fa02000000000065cd1d00000000`)
    expect(ix.accounts?.[0]?.role).toBe(WRITABLE_SIGNER)
    expect(ix.accounts).toHaveLength(vectors.instructions.init_pool.accounts.length)
  })

  it('encodes every set_config variant the script sends, user cap before pool cap', async () => {
    const keys = await poolKeys()
    const config = vectors.discriminators.set_config
    expect(hex(setCaps(admin, keys, 50_000_000n, 500_000_000n).data)).toBe(
      `${config}0080f0fa02000000000065cd1d00000000`,
    )
    expect(hex(setPaused(admin, keys, true).data)).toBe(`${config}0101`)
    expect(hex(setPaused(admin, keys, false).data)).toBe(`${config}0100`)
    expect(hex(setProtocolFee(admin, keys, 10).data)).toBe(`${config}040a00`)
    expect(setPaused(admin, keys, true).accounts?.map((meta) => [meta.address, meta.role])).toEqual([
      [admin.address, READONLY_SIGNER],
      [keys.pool, WRITABLE],
    ])
  })

  it('encodes AddMarket as the borsh enum variant 2 with a zero-padded symbol and the orderbook last', async () => {
    const orderbook = address('71Si24E4uc3oCaPbPZTozC1ptSNNqygjjebxSmErSsC2')
    const ix = addMarket(admin, await poolKeys(), {
      index: 1,
      symbol: 'SOL',
      orderbook,
      imBps: 2000,
      mmBps: 1000,
      liqFeeBps: 50,
    })
    expect(hex(ix.data)).toBe(`${vectors.discriminators.set_config}0201534f4c0000000000d007e8033200`)
    expect(ix.accounts?.map((meta) => meta.address)).toEqual([admin.address, vectors.pdas.pool.address, orderbook])
  })

  it('funds insurance with the exact account list and roles of the Rust harness', async () => {
    const keys = await poolKeys()
    const ix = await fundInsurance(admin, keys, phoenix, 7n)
    expect(ix.accounts?.map((meta) => [meta.address, meta.role])).toEqual([
      [admin.address, READONLY_SIGNER],
      [keys.pool, WRITABLE],
      [await ata(admin.address, USDC_MINT), WRITABLE],
      [keys.poolUsdc, WRITABLE],
      [keys.poolPhoenix, WRITABLE],
      [USDC_MINT, READONLY],
      ['PhUsd11YkbjSaWjFncfAAmatntsjx3MgDR9B6g1ks3A', WRITABLE],
      ['EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy', READONLY],
      ['6ur7v6AXNpnHeEb6xuk7PyezvZ1i5GrgYyWZkNCpzbRz', READONLY],
      ['FKcEb4TdPDTRuMnQDpSEPQBcrm15S73xiUD6Qf8ZLUkq', WRITABLE],
      ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', READONLY],
      ['EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih', READONLY],
      ['GdxfTLSsdSY37G6fZoYtdGDSfgFnbT2EmRpuePZxWShS', READONLY],
      ['2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ', WRITABLE],
      [keys.trader, WRITABLE],
      [phoenix.globalVault, WRITABLE],
      [phoenix.globalTraderIndex[0], WRITABLE],
      [phoenix.activeTraderBuffer[0], WRITABLE],
    ])
    expect(ix.accounts).toHaveLength(vectors.instructions.fund_insurance.accounts.length)
    expect(hex(ix.data)).toBe(`${vectors.discriminators.fund_insurance}07000000000000000101`)
  })

  it('converts USDC to atoms exactly and refuses anything ambiguous', () => {
    expect(usdcAtoms('12.5')).toBe(12_500_000n)
    expect(usdcAtoms('0.000001')).toBe(1n)
    expect(usdcAtoms('500')).toBe(500_000_000n)
    for (const bad of ['1.0000001', '-1', '1e3', '', '1,5', '.5']) expect(() => usdcAtoms(bad)).toThrow()
  })

  it('refuses a fee that would silently encode as 0', () => {
    expect(bps('10')).toBe(10)
    for (const bad of ['abc', '', '5.5', '-1', '1e1']) expect(() => bps(bad)).toThrow()
  })
})
