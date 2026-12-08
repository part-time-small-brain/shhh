import {
  AccountRole,
  type AccountMeta,
  type Address,
  address,
  getAddressEncoder,
  getBase16Encoder,
  getProgramDerivedAddress,
  getU16Encoder,
  getU64Encoder,
  getU8Encoder,
  type Instruction,
  type ReadonlyUint8Array,
  type TransactionSigner,
} from '@solana/kit'
import vectors from '../../../testdata/vectors.json' with { type: 'json' }

export const POOL_PROGRAM = address(vectors.programId)
export const POOL_SEED = 'pool'
export const USER_SEED = 'user'
export const PHOENIX_PROGRAM = address('EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih')
export const PHOENIX_GLOBAL_CONFIG = address('2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ')
export const USDC_MINT = address('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')
export const CANONICAL_MINT = address('PhUsd11YkbjSaWjFncfAAmatntsjx3MgDR9B6g1ks3A')
const PHOENIX_LOG_AUTHORITY = address('GdxfTLSsdSY37G6fZoYtdGDSfgFnbT2EmRpuePZxWShS')
const EMBER_PROGRAM = address('EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy')
const TOKEN_PROGRAM = address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')
const ATA_PROGRAM = address('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')
const SYSTEM_PROGRAM = address('11111111111111111111111111111111')

export type PhoenixAccounts = {
  globalVault: Address
  perpAssetMap: Address
  withdrawQueue: Address
  globalTraderIndex: Address[]
  activeTraderBuffer: Address[]
}

export type PoolKeys = {
  pool: Address
  trader: Address
  poolUsdc: Address
  poolPhoenix: Address
}

type Discriminator = keyof typeof vectors.discriminators

const key = getAddressEncoder()
const u8 = (value: number) => getU8Encoder().encode(value)
const u16 = (value: number) => getU16Encoder().encode(value)
const u64 = (value: bigint) => getU64Encoder().encode(value)

const writable = (account: Address): AccountMeta => ({ address: account, role: AccountRole.WRITABLE })
const readonly = (account: Address): AccountMeta => ({ address: account, role: AccountRole.READONLY })
const signer = (account: TransactionSigner, role: AccountRole) => ({ address: account.address, role, signer: account })

function discriminator(name: Discriminator): ReadonlyUint8Array {
  return getBase16Encoder().encode(vectors.discriminators[name])
}

function ix(name: Discriminator, args: ReadonlyUint8Array[], accounts: AccountMeta[]): Instruction {
  return { programAddress: POOL_PROGRAM, accounts, data: new Uint8Array([discriminator(name), ...args].flatMap((part) => [...part])) }
}

export async function ata(owner: Address, mint: Address, tokenProgram: Address = TOKEN_PROGRAM): Promise<Address> {
  const [found] = await getProgramDerivedAddress({
    programAddress: ATA_PROGRAM,
    seeds: [key.encode(owner), key.encode(tokenProgram), key.encode(mint)],
  })
  return found
}

export async function userAccount(alias: Address): Promise<Address> {
  const [found] = await getProgramDerivedAddress({ programAddress: POOL_PROGRAM, seeds: [USER_SEED, key.encode(alias)] })
  return found
}

export async function splineCollection(orderbook: Address): Promise<Address> {
  const [found] = await getProgramDerivedAddress({ programAddress: PHOENIX_PROGRAM, seeds: ['spline', key.encode(orderbook)] })
  return found
}

export async function poolKeys(): Promise<PoolKeys> {
  const [pool] = await getProgramDerivedAddress({ programAddress: POOL_PROGRAM, seeds: [POOL_SEED] })
  const [trader] = await getProgramDerivedAddress({
    programAddress: PHOENIX_PROGRAM,
    seeds: ['trader', key.encode(pool), new Uint8Array([0, 0])],
  })
  return {
    pool,
    trader,
    poolUsdc: await ata(pool, USDC_MINT),
    poolPhoenix: await ata(pool, CANONICAL_MINT),
  }
}

export async function createAta(payer: TransactionSigner, owner: Address, mint: Address, tokenProgram: Address = TOKEN_PROGRAM): Promise<Instruction> {
  return {
    programAddress: ATA_PROGRAM,
    accounts: [
      signer(payer, AccountRole.WRITABLE_SIGNER),
      writable(await ata(owner, mint, tokenProgram)),
      readonly(owner),
      readonly(mint),
      readonly(SYSTEM_PROGRAM),
      readonly(tokenProgram),
    ],
    data: u8(1),
  }
}

export function lockCloseAuthority(owner: TransactionSigner, account: Address, authority: Address, tokenProgram: Address = TOKEN_PROGRAM): Instruction {
  return {
    programAddress: tokenProgram,
    accounts: [writable(account), signer(owner, AccountRole.READONLY_SIGNER)],
    data: new Uint8Array([6, 3, 1, ...key.encode(authority)]),
  }
}

export function initPool(admin: TransactionSigner, keys: PoolKeys, userCap: bigint, poolCap: bigint): Instruction {
  return ix(
    'init_pool',
    [u64(userCap), u64(poolCap)],
    [signer(admin, AccountRole.WRITABLE_SIGNER), writable(keys.pool), readonly(keys.trader), readonly(SYSTEM_PROGRAM)],
  )
}

function setConfig(admin: TransactionSigner, keys: PoolKeys, change: ReadonlyUint8Array[], extra: AccountMeta[] = []) {
  return ix('set_config', change, [signer(admin, AccountRole.READONLY_SIGNER), writable(keys.pool), ...extra])
}

export const NO_CAP = 2n ** 64n - 1n

export function setCaps(admin: TransactionSigner, keys: PoolKeys, userCap: bigint, poolCap: bigint): Instruction {
  return setConfig(admin, keys, [u8(0), u64(userCap), u64(poolCap)])
}

export function setPaused(admin: TransactionSigner, keys: PoolKeys, paused: boolean): Instruction {
  return setConfig(admin, keys, [u8(1), u8(paused ? 1 : 0)])
}

export type Fees = { deposit: bigint; withdraw: bigint; order: bigint; chargeRent: boolean }

export function setFees(admin: TransactionSigner, keys: PoolKeys, fees: Fees): Instruction {
  return setConfig(admin, keys, [u8(6), u64(fees.deposit), u64(fees.withdraw), u64(fees.order), u8(fees.chargeRent ? 1 : 0)])
}

export function setRentReceiver(admin: TransactionSigner, keys: PoolKeys, receiver: Address): Instruction {
  return setConfig(admin, keys, [u8(7), key.encode(receiver)])
}

export function setAdmin(admin: TransactionSigner, keys: PoolKeys, next: TransactionSigner): Instruction {
  return setConfig(admin, keys, [u8(5)], [signer(next, AccountRole.READONLY_SIGNER)])
}

export type MarketParams = {
  index: number
  symbol: string
  orderbook: Address
  imBps: number
  mmBps: number
  liqFeeBps: number
}

export function addMarket(admin: TransactionSigner, keys: PoolKeys, market: MarketParams): Instruction {
  const symbol = new Uint8Array(8)
  symbol.set(new TextEncoder().encode(market.symbol))
  return setConfig(
    admin,
    keys,
    [u8(2), u8(market.index), symbol, u16(market.imBps), u16(market.mmBps), u16(market.liqFeeBps)],
    [readonly(market.orderbook)],
  )
}

export function setProtocolFee(admin: TransactionSigner, keys: PoolKeys, feeBps: number): Instruction {
  return setConfig(admin, keys, [u8(4), u16(feeBps)])
}

export async function openUser(alias: TransactionSigner, payer: TransactionSigner): Promise<Instruction> {
  return ix(
    'open_user',
    [],
    [
      signer(alias, AccountRole.READONLY_SIGNER),
      signer(payer, AccountRole.WRITABLE_SIGNER),
      writable(await userAccount(alias.address)),
      readonly(SYSTEM_PROGRAM),
    ],
  )
}

const tailArgs = (phoenix: PhoenixAccounts) => [
  u8(phoenix.globalTraderIndex.length),
  u8(phoenix.activeTraderBuffer.length),
]
const tail = (phoenix: PhoenixAccounts) => [
  ...phoenix.globalTraderIndex.map(writable),
  ...phoenix.activeTraderBuffer.map(writable),
]

async function moneyAccounts(keys: PoolKeys, phoenix: PhoenixAccounts, usdcAccount: Address, out: boolean) {
  const ember = async (seed: string) =>
    (await getProgramDerivedAddress({ programAddress: EMBER_PROGRAM, seeds: [key.encode(PHOENIX_PROGRAM), seed] }))[0]
  return [
    writable(keys.pool),
    writable(usdcAccount),
    writable(keys.poolUsdc),
    writable(keys.poolPhoenix),
    readonly(USDC_MINT),
    writable(CANONICAL_MINT),
    readonly(EMBER_PROGRAM),
    readonly(await ember('state')),
    writable(await ember('vault')),
    readonly(TOKEN_PROGRAM),
    readonly(PHOENIX_PROGRAM),
    readonly(PHOENIX_LOG_AUTHORITY),
    writable(PHOENIX_GLOBAL_CONFIG),
    writable(keys.trader),
    writable(phoenix.globalVault),
    out ? writable(phoenix.perpAssetMap) : readonly(phoenix.perpAssetMap),
    ...(out ? [writable(phoenix.withdrawQueue)] : []),
    ...tail(phoenix),
  ]
}

export async function deposit(
  alias: TransactionSigner,
  keys: PoolKeys,
  phoenix: PhoenixAccounts,
  amount: bigint,
): Promise<Instruction> {
  return ix(
    'deposit',
    [u64(amount), ...tailArgs(phoenix)],
    [
      signer(alias, AccountRole.READONLY_SIGNER),
      writable(await userAccount(alias.address)),
      ...(await moneyAccounts(keys, phoenix, await ata(alias.address, USDC_MINT), false)),
    ],
  )
}

export async function withdraw(
  alias: TransactionSigner,
  keys: PoolKeys,
  phoenix: PhoenixAccounts,
  destinationUsdc: Address,
  amount: bigint,
): Promise<Instruction> {
  return ix(
    'withdraw',
    [u64(amount), ...tailArgs(phoenix)],
    [
      signer(alias, AccountRole.READONLY_SIGNER),
      writable(await userAccount(alias.address)),
      ...(await moneyAccounts(keys, phoenix, destinationUsdc, true)),
    ],
  )
}

export async function fundInsurance(
  funder: TransactionSigner,
  keys: PoolKeys,
  phoenix: PhoenixAccounts,
  amount: bigint,
): Promise<Instruction> {
  return ix(
    'fund_insurance',
    [u64(amount), ...tailArgs(phoenix)],
    [
      signer(funder, AccountRole.READONLY_SIGNER),
      ...(await moneyAccounts(keys, phoenix, await ata(funder.address, USDC_MINT), false)),
    ],
  )
}

export async function claimFees(
  admin: TransactionSigner,
  keys: PoolKeys,
  phoenix: PhoenixAccounts,
  destinationUsdc: Address,
  amount: bigint,
): Promise<Instruction> {
  return ix(
    'claim_fees',
    [u64(amount), ...tailArgs(phoenix)],
    [signer(admin, AccountRole.READONLY_SIGNER), ...(await moneyAccounts(keys, phoenix, destinationUsdc, true))],
  )
}

async function marketAccounts(keys: PoolKeys, phoenix: PhoenixAccounts, orderbook: Address) {
  return [
    writable(keys.pool),
    writable(keys.trader),
    readonly(PHOENIX_PROGRAM),
    readonly(PHOENIX_LOG_AUTHORITY),
    writable(PHOENIX_GLOBAL_CONFIG),
    writable(phoenix.perpAssetMap),
    writable(orderbook),
    writable(await splineCollection(orderbook)),
    ...tail(phoenix),
  ]
}

export type Order = {
  marketIndex: number
  orderbook: Address
  side: 'buy' | 'sell'
  baseLots: bigint
  limitPriceTicks: bigint
  reduceOnly: boolean
}

export async function placeMarketOrder(
  alias: TransactionSigner,
  keys: PoolKeys,
  phoenix: PhoenixAccounts,
  order: Order,
): Promise<Instruction> {
  return ix(
    'place_market_order',
    [
      u8(order.marketIndex),
      u8(order.side === 'buy' ? 0 : 1),
      u64(order.baseLots),
      u64(order.limitPriceTicks),
      u8(order.reduceOnly ? 1 : 0),
      ...tailArgs(phoenix),
    ],
    [
      signer(alias, AccountRole.READONLY_SIGNER),
      writable(await userAccount(alias.address)),
      ...(await marketAccounts(keys, phoenix, order.orderbook)),
    ],
  )
}

export async function liquidate(
  liquidator: TransactionSigner,
  target: Address,
  keys: PoolKeys,
  phoenix: PhoenixAccounts,
  marketIndex: number,
  orderbook: Address,
): Promise<Instruction> {
  return ix(
    'liquidate',
    [u8(marketIndex), ...tailArgs(phoenix)],
    [
      signer(liquidator, AccountRole.READONLY_SIGNER),
      writable(await userAccount(liquidator.address)),
      writable(target),
      ...(await marketAccounts(keys, phoenix, orderbook)),
    ],
  )
}

export async function closeInsurancePosition(
  caller: TransactionSigner,
  keys: PoolKeys,
  phoenix: PhoenixAccounts,
  marketIndex: number,
  orderbook: Address,
): Promise<Instruction> {
  return ix(
    'close_insurance_position',
    [u8(marketIndex), ...tailArgs(phoenix)],
    [signer(caller, AccountRole.READONLY_SIGNER), ...(await marketAccounts(keys, phoenix, orderbook))],
  )
}

export async function closeAccount(
  closer: TransactionSigner,
  owner: Address,
  destination: Address,
  keys: PoolKeys,
): Promise<Instruction> {
  return ix(
    'close_account',
    [],
    [
      signer(closer, AccountRole.READONLY_SIGNER),
      writable(await userAccount(owner)),
      writable(keys.pool),
      writable(destination),
      writable(await ata(owner, USDC_MINT)),
      readonly(TOKEN_PROGRAM),
    ],
  )
}

export function reconcile(keys: PoolKeys): Instruction {
  return ix('reconcile', [], [writable(keys.pool), readonly(keys.trader)])
}
