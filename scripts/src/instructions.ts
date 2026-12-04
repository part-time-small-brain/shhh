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
import vectors from '../../testdata/vectors.json' with { type: 'json' }

export const POOL_PROGRAM = address(vectors.programId)
export const PHOENIX_PROGRAM = address('EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih')
export const PHOENIX_GLOBAL_CONFIG = address('2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ')
const PHOENIX_LOG_AUTHORITY = address('GdxfTLSsdSY37G6fZoYtdGDSfgFnbT2EmRpuePZxWShS')
const EMBER_PROGRAM = address('EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy')
const TOKEN_PROGRAM = address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')
const ATA_PROGRAM = address('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')
const SYSTEM_PROGRAM = address('11111111111111111111111111111111')
export const USDC_MINT = address('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')
export const CANONICAL_MINT = address('PhUsd11YkbjSaWjFncfAAmatntsjx3MgDR9B6g1ks3A')

export type PhoenixTail = {
  globalVault: Address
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

function ix(name: Discriminator, args: ReadonlyUint8Array[], accounts: AccountMeta[]): Instruction {
  const discriminator = getBase16Encoder().encode(vectors.discriminators[name])
  return { programAddress: POOL_PROGRAM, accounts, data: new Uint8Array([discriminator, ...args].flatMap((part) => [...part])) }
}

export async function ata(owner: Address, mint: Address): Promise<Address> {
  const [found] = await getProgramDerivedAddress({
    programAddress: ATA_PROGRAM,
    seeds: [key.encode(owner), key.encode(TOKEN_PROGRAM), key.encode(mint)],
  })
  return found
}

export async function poolKeys(): Promise<PoolKeys> {
  const [pool] = await getProgramDerivedAddress({ programAddress: POOL_PROGRAM, seeds: ['pool'] })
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

export async function createAta(payer: TransactionSigner, owner: Address, mint: Address): Promise<Instruction> {
  return {
    programAddress: ATA_PROGRAM,
    accounts: [
      signer(payer, AccountRole.WRITABLE_SIGNER),
      writable(await ata(owner, mint)),
      readonly(owner),
      readonly(mint),
      readonly(SYSTEM_PROGRAM),
      readonly(TOKEN_PROGRAM),
    ],
    data: u8(1),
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

export function setCaps(admin: TransactionSigner, keys: PoolKeys, userCap: bigint, poolCap: bigint): Instruction {
  return setConfig(admin, keys, [u8(0), u64(userCap), u64(poolCap)])
}

export function setPaused(admin: TransactionSigner, keys: PoolKeys, paused: boolean): Instruction {
  return setConfig(admin, keys, [u8(1), u8(paused ? 1 : 0)])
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

export async function fundInsurance(
  funder: TransactionSigner,
  keys: PoolKeys,
  phoenix: PhoenixTail,
  amount: bigint,
): Promise<Instruction> {
  const ember = async (seed: string) =>
    (await getProgramDerivedAddress({ programAddress: EMBER_PROGRAM, seeds: [key.encode(PHOENIX_PROGRAM), seed] }))[0]
  return ix(
    'fund_insurance',
    [u64(amount), u8(phoenix.globalTraderIndex.length), u8(phoenix.activeTraderBuffer.length)],
    [
      signer(funder, AccountRole.READONLY_SIGNER),
      writable(keys.pool),
      writable(await ata(funder.address, USDC_MINT)),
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
      ...phoenix.globalTraderIndex.map(writable),
      ...phoenix.activeTraderBuffer.map(writable),
    ],
  )
}

export function bps(text: string): number {
  if (!/^\d{1,5}$/.test(text)) throw new Error(`bad bps: ${text}`)
  return Number(text)
}

export function usdcAtoms(text: string): bigint {
  const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(text)
  if (!match?.[1]) throw new Error(`bad USDC amount: ${text}`)
  return BigInt(match[1]) * 1_000_000n + BigInt((match[2] ?? '').padEnd(6, '0'))
}
