import { AccountRole, address, createNoopSigner, getAddressEncoder, getBase16Encoder } from '@solana/kit'
import { describe, expect, it } from 'vitest'
import vectors from '../../../testdata/vectors.json' with { type: 'json' }
import { decodePool, decodeUserAccount } from './accounts.ts'
import {
  addMarket,
  ata,
  claimFees,
  closeAccount,
  closeInsurancePosition,
  createAta,
  deposit,
  fundInsurance,
  initPool,
  liquidate,
  lockCloseAuthority,
  openUser,
  type PhoenixAccounts,
  placeMarketOrder,
  poolKeys,
  reconcile,
  setAdmin,
  setCaps,
  setFees,
  setRentReceiver,
  setPaused,
  setProtocolFee,
  splineCollection,
  USDC_MINT,
  userAccount,
  withdraw,
} from './instructions.ts'

const phoenix: PhoenixAccounts = {
  globalVault: address('csZXgw2G58hbiWc9ndxaxrQVYVvqdXgQzYLuznEzHJu'),
  perpAssetMap: address('2nHGAaEw3D5dd4hVueaUNoygkQFmoeKqRQWnSPqSMFUC'),
  withdrawQueue: address('3c3NTwpg7yW91FxijkHBXwVH1xUifun3Z8TC5eW5Si3K'),
  globalTraderIndex: [address('HCrPXLByGqRh2szQi3gj7oRdRVBNi1gccAyn4CQCT3HK')],
  activeTraderBuffer: [address('2U32rSzzrQS3eVmGHsnbw5kcqKF3wQXpHGd3hMq5YJok')],
}
const SOL_BOOK = address('71Si24E4uc3oCaPbPZTozC1ptSNNqygjjebxSmErSsC2')
const admin = createNoopSigner(address('CFupopDymBDnia6zh8vRxY6oKJp8WPaKahv4ooFebyEw'))
const alias = createNoopSigner(address('9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM'))
const sponsor = createNoopSigner(address('4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T'))
const hex = (data: ArrayLike<number> | undefined) => Buffer.from(Uint8Array.from(data ?? [])).toString('hex')
const metas = (ix: { accounts?: readonly { address: string; role: AccountRole }[] }) =>
  ix.accounts?.map((meta) => [meta.address, meta.role])
const { READONLY, WRITABLE, READONLY_SIGNER, WRITABLE_SIGNER } = AccountRole

async function fundInsuranceAccounts(funder: string) {
  const keys = await poolKeys()
  return [
    [keys.pool, WRITABLE],
    [await ata(address(funder), USDC_MINT), WRITABLE],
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
    [phoenix.perpAssetMap, READONLY],
  ]
}
const phoenixTail = [
  [phoenix.globalTraderIndex[0], WRITABLE],
  [phoenix.activeTraderBuffer[0], WRITABLE],
]

describe('pool addresses', () => {
  it('derives the pool, its Phoenix trader, user accounts and splines like the program and Phoenix', async () => {
    const keys = await poolKeys()
    expect(keys.pool).toBe(vectors.pdas.pool.address)
    expect(keys.trader).toBe('3HY4tyD9YRMXqX5ykRsJ9gTYUtG3rxv6ZwDfB5KNqZdx')
    expect(await userAccount(admin.address)).toBe('682kR7rWh7KGrnnHXQp418XnjT6pWWfb7bpraLRqqtHU')
    expect(await splineCollection(SOL_BOOK)).toBe('EVhkquLbfm5rDRXtZu9FoyDSXX5mYq2EYU6yD8zfKEqM')
  })
})

function documentedRole(name: string): AccountRole {
  const tokens = (/\(([^)]*)\)/.exec(name)?.[1] ?? '').split(',').map((token) => token.trim())
  const signs = tokens.includes('signer')
  const writes = tokens.includes('w')
  if (signs) return writes ? WRITABLE_SIGNER : READONLY_SIGNER
  return writes ? WRITABLE : READONLY
}

describe('every builder matches the account roles documented in vectors.json', async () => {
  const keys = await poolKeys()
  const destination = address('So11111111111111111111111111111111111111112')
  const builders: Record<keyof typeof vectors.instructions, () => Promise<{ accounts?: readonly { role: AccountRole }[] }>> = {
    init_pool: async () => initPool(admin, keys, 1n, 1n),
    open_user: () => openUser(alias, sponsor),
    deposit: () => deposit(alias, keys, phoenix, 1n),
    withdraw: () => withdraw(alias, keys, phoenix, destination, 1n),
    place_market_order: () =>
      placeMarketOrder(alias, keys, phoenix, {
        marketIndex: 0,
        orderbook: SOL_BOOK,
        side: 'buy',
        baseLots: 1n,
        limitPriceTicks: 1n,
        reduceOnly: false,
      }),
    liquidate: async () => liquidate(admin, await userAccount(alias.address), keys, phoenix, 0, SOL_BOOK),
    set_config: async () =>
      addMarket(admin, keys, { index: 0, symbol: 'SOL', orderbook: SOL_BOOK, imBps: 2000, mmBps: 1000, liqFeeBps: 50 }),
    fund_insurance: () => fundInsurance(admin, keys, phoenix, 1n),
    claim_fees: () => claimFees(admin, keys, phoenix, destination, 1n),
    close_account: () => closeAccount(alias, alias.address, destination, keys),
    reconcile: async () => reconcile(keys),
    close_insurance_position: () => closeInsurancePosition(admin, keys, phoenix, 0, SOL_BOOK),
  }
  for (const [name, build] of Object.entries(builders)) {
    it(name, async () => {
      const documented = vectors.instructions[name as keyof typeof vectors.instructions].accounts.map(documentedRole)
      expect((await build()).accounts?.map((meta) => meta.role)).toEqual(documented)
    })
  }
})

describe('admin instructions', () => {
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
    expect(hex(setAdmin(admin, keys, alias).data)).toBe(`${config}05`)
    expect(hex(setFees(admin, keys, { deposit: 10_000n, withdraw: 20_000n, order: 0n, chargeRent: true }).data)).toBe(
      `${config}061027000000000000204e000000000000000000000000000001`,
    )
    expect(hex(setRentReceiver(admin, keys, alias.address).data)).toBe(
      `${config}07${Buffer.from(getAddressEncoder().encode(alias.address)).toString('hex')}`,
    )
    expect(metas(setAdmin(admin, keys, alias))).toEqual([
      [admin.address, READONLY_SIGNER],
      [keys.pool, WRITABLE],
      [alias.address, READONLY_SIGNER],
    ])
    expect(metas(setPaused(admin, keys, true))).toEqual([
      [admin.address, READONLY_SIGNER],
      [keys.pool, WRITABLE],
    ])
  })

  it('encodes AddMarket as the borsh enum variant 2 with a zero-padded symbol and the orderbook last', async () => {
    const ix = addMarket(admin, await poolKeys(), {
      index: 1,
      symbol: 'SOL',
      orderbook: SOL_BOOK,
      imBps: 2000,
      mmBps: 1000,
      liqFeeBps: 50,
    })
    expect(hex(ix.data)).toBe(`${vectors.discriminators.set_config}0201534f4c0000000000d007e8033200`)
    expect(ix.accounts?.map((meta) => meta.address)).toEqual([admin.address, vectors.pdas.pool.address, SOL_BOOK])
  })

  it('funds insurance with the exact account list and roles of the Rust harness', async () => {
    const ix = await fundInsurance(admin, await poolKeys(), phoenix, 7n)
    expect(metas(ix)).toEqual([
      [admin.address, READONLY_SIGNER],
      ...(await fundInsuranceAccounts(admin.address)),
      ...phoenixTail,
    ])
    expect(ix.accounts).toHaveLength(vectors.instructions.fund_insurance.accounts.length)
    expect(hex(ix.data)).toBe(`${vectors.discriminators.fund_insurance}07000000000000000101`)
  })

  it('claims fees to an explicit destination through the withdraw path, without a user account', async () => {
    const destination = address('So11111111111111111111111111111111111111112')
    const ix = await claimFees(admin, await poolKeys(), phoenix, destination, 5n)
    expect(ix.accounts?.[0]).toMatchObject({ address: admin.address, role: READONLY_SIGNER })
    expect(ix.accounts?.[2]?.address).toBe(destination)
    expect(ix.accounts).toHaveLength(vectors.instructions.claim_fees.accounts.length)
    expect(hex(ix.data)).toBe(`${vectors.discriminators.claim_fees}05000000000000000101`)
  })
})

describe('user instructions', () => {
  it('opens a user account with the sponsor paying rent and the alias only signing', async () => {
    const ix = await openUser(alias, sponsor)
    expect(metas(ix)).toEqual([
      [alias.address, READONLY_SIGNER],
      [sponsor.address, WRITABLE_SIGNER],
      [await userAccount(alias.address), WRITABLE],
      ['11111111111111111111111111111111', READONLY],
    ])
    expect(hex(ix.data)).toBe(vectors.discriminators.open_user)
  })

  it("creates only the alias's own classic-Token USDC account, idempotently, and locks it to the pool against closing", async () => {
    const aliasUsdc = await ata(alias.address, USDC_MINT)
    const create = await createAta(sponsor, alias.address, USDC_MINT)
    expect(create.programAddress).toBe('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')
    expect(metas(create)).toEqual([
      [sponsor.address, WRITABLE_SIGNER],
      [aliasUsdc, WRITABLE],
      [alias.address, READONLY],
      [USDC_MINT, READONLY],
      ['11111111111111111111111111111111', READONLY],
      ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', READONLY],
    ])
    expect(hex(create.data)).toBe('01')
    const lock = lockCloseAuthority(alias, aliasUsdc, address(vectors.pdas.pool.address))
    expect(lock.programAddress).toBe('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')
    expect(metas(lock)).toEqual([
      [aliasUsdc, WRITABLE],
      [alias.address, READONLY_SIGNER],
    ])
    expect(hex(lock.data)).toBe(`060301${hex(getAddressEncoder().encode(address(vectors.pdas.pool.address)))}`)
  })

  it('deposits from the alias USDC account into its own user account', async () => {
    const ix = await deposit(alias, await poolKeys(), phoenix, 20_000_000n)
    expect(metas(ix)).toEqual([
      [alias.address, READONLY_SIGNER],
      [await userAccount(alias.address), WRITABLE],
      ...(await fundInsuranceAccounts(alias.address)),
      ...phoenixTail,
    ])
    expect(ix.accounts).toHaveLength(vectors.instructions.deposit.accounts.length)
    expect(hex(ix.data)).toBe(`${vectors.discriminators.deposit}002d3101000000000101`)
  })

  it('withdraws to the given destination, never to a default, with the perp asset map and withdraw queue', async () => {
    const destination = address('So11111111111111111111111111111111111111112')
    const ix = await withdraw(alias, await poolKeys(), phoenix, destination, 1n)
    const accounts = metas(ix) ?? []
    expect(accounts[3]).toEqual([destination, WRITABLE])
    expect(accounts.slice(-4)).toEqual([[phoenix.perpAssetMap, WRITABLE], [phoenix.withdrawQueue, WRITABLE], ...phoenixTail])
    expect(ix.accounts).toHaveLength(vectors.instructions.withdraw.accounts.length)
    expect(hex(ix.data)).toBe(`${vectors.discriminators.withdraw}01000000000000000101`)
  })

  it('places a market order with every field in program order and reduce_only as a byte', async () => {
    const keys = await poolKeys()
    const ix = await placeMarketOrder(alias, keys, phoenix, {
      marketIndex: 1,
      orderbook: SOL_BOOK,
      side: 'sell',
      baseLots: 7n,
      limitPriceTicks: 9n,
      reduceOnly: true,
    })
    expect(hex(ix.data)).toBe(`${vectors.discriminators.place_market_order}010107000000000000000900000000000000010101`)
    expect(metas(ix)).toEqual([
      [alias.address, READONLY_SIGNER],
      [await userAccount(alias.address), WRITABLE],
      [keys.pool, WRITABLE],
      [keys.trader, WRITABLE],
      ['EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih', READONLY],
      ['GdxfTLSsdSY37G6fZoYtdGDSfgFnbT2EmRpuePZxWShS', READONLY],
      ['2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ', WRITABLE],
      [phoenix.perpAssetMap, WRITABLE],
      [SOL_BOOK, WRITABLE],
      ['EVhkquLbfm5rDRXtZu9FoyDSXX5mYq2EYU6yD8zfKEqM', WRITABLE],
      ...phoenixTail,
    ])
    expect(ix.accounts).toHaveLength(vectors.instructions.place_market_order.accounts.length)
  })

  it('closes the owner account with its USDC account into the given destination', async () => {
    const keys = await poolKeys()
    const destination = address('So11111111111111111111111111111111111111112')
    const ix = await closeAccount(sponsor, alias.address, destination, keys)
    expect(hex(ix.data)).toBe(vectors.discriminators.close_account)
    expect(metas(ix)).toEqual([
      [sponsor.address, READONLY_SIGNER],
      [await userAccount(alias.address), WRITABLE],
      [keys.pool, WRITABLE],
      [destination, WRITABLE],
      [await ata(alias.address, USDC_MINT), WRITABLE],
      ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', READONLY],
    ])
  })

  it('liquidates into the liquidator own user account, never the target', async () => {
    const keys = await poolKeys()
    const target = await userAccount(alias.address)
    const ix = await liquidate(admin, target, keys, phoenix, 0, SOL_BOOK)
    expect(metas(ix)?.slice(0, 4)).toEqual([
      [admin.address, READONLY_SIGNER],
      [await userAccount(admin.address), WRITABLE],
      [target, WRITABLE],
      [keys.pool, WRITABLE],
    ])
    expect(ix.accounts).toHaveLength(vectors.instructions.liquidate.accounts.length)
    expect(hex(ix.data)).toBe(`${vectors.discriminators.liquidate}000101`)
  })

  it('closes an insurance position and reconciles with the documented account lists', async () => {
    const keys = await poolKeys()
    const close = await closeInsurancePosition(admin, keys, phoenix, 1, SOL_BOOK)
    expect(close.accounts).toHaveLength(vectors.instructions.close_insurance_position.accounts.length)
    expect(hex(close.data)).toBe(`${vectors.discriminators.close_insurance_position}010101`)
    expect(metas(reconcile(keys))).toEqual([
      [keys.pool, WRITABLE],
      [keys.trader, READONLY],
    ])
  })
})

describe('decoders', () => {
  const blank = (account: { discriminator: string; size: number }) => {
    const data = new Uint8Array(account.size)
    data.set(getBase16Encoder().encode(account.discriminator))
    return data
  }

  it('reads a short position in a later slot as negative and skips empty slots', () => {
    const data = blank(vectors.accounts.UserAccount)
    data.set(getAddressEncoder().encode(alias.address), 16)
    const view = new DataView(data.buffer)
    view.setBigInt64(48, -5n, true)
    const slot = 56 + 3 * 32
    data[slot] = 1
    view.setBigInt64(slot + 8, -250n, true)
    view.setBigInt64(slot + 16, 1_000n, true)
    data[10] = 1
    data[11] = 1
    view.setBigUint64(312, 42n, true)
    expect(decodeUserAccount(data)).toEqual({
      version: 0,
      setupPending: true,
      rentPaid: true,
      rentPaidWithUsdcAccount: false,
      createdSlot: 42n,
      owner: alias.address,
      collateral: -5n,
      positions: [{ marketIndex: 1, baseLots: -250n, virtualQuoteLots: 1_000n, fundingSnapshot: 0n }],
    })
  })

  it('refuses bytes from another account type or size', () => {
    expect(() => decodePool(blank(vectors.accounts.UserAccount))).toThrow()
    expect(() => decodeUserAccount(blank(vectors.accounts.Pool))).toThrow()
    expect(() => decodePool(blank(vectors.accounts.Pool).subarray(0, 1000))).toThrow()
    expect(decodePool(blank(vectors.accounts.Pool)).markets).toEqual([])
  })

  it('reads the flat fees, the rent switch and the rent receiver from the pool', () => {
    const data = blank(vectors.accounts.Pool)
    const view = new DataView(data.buffer)
    ;[10_000n, 20_000n, 5_000n].forEach((fee, i) => view.setBigUint64(1096 + 8 * i, fee, true))
    data[1120] = 1
    data.set(getAddressEncoder().encode(alias.address), 1128)
    const { depositFee, withdrawFee, orderFee, chargeRent, rentReceiver } = decodePool(data)
    expect([depositFee, withdrawFee, orderFee, chargeRent, rentReceiver]).toEqual([
      10_000n,
      20_000n,
      5_000n,
      true,
      alias.address,
    ])
  })
})
