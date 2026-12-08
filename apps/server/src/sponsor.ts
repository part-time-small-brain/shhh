import { isIPv6 } from 'node:net'
import { ata, buyGas, createAta, lockCloseAuthority, POOL_PROGRAM, poolKeys, poolTransaction, USDC_MINT } from '@shhh/sdk'
import {
  type Address,
  type Blockhash,
  compileTransactionMessage,
  createNoopSigner,
  getCompiledTransactionMessageDecoder,
  getCompiledTransactionMessageEncoder,
  getPublicKeyFromAddress,
  getTransactionDecoder,
  type Instruction,
  verifySignature,
} from '@solana/kit'
import vectors from '../../../testdata/vectors.json' with { type: 'json' }

const OPEN_USER = vectors.discriminators.open_user
const CLOSE_ACCOUNT = vectors.discriminators.close_account
const DEPOSIT = vectors.discriminators.deposit
const SPONSORED = new Set([
  OPEN_USER,
  CLOSE_ACCOUNT,
  DEPOSIT,
  vectors.discriminators.withdraw,
  vectors.discriminators.place_market_order,
])
const OPEN_USER_PAYER = 1
const CLOSE_ACCOUNT_DESTINATION = 3
const LIMITS = {
  perAddressPerMinute: 30,
  perAliasPerMinute: 10,
  openUserPerAddressPerHour: 3,
  openUserWithoutDepositPerHour: 6,
}
const KORA_TIMEOUT_MS = 90_000

export class Refused extends Error {}

const json = (value: unknown) => JSON.stringify(value, (_, field) => (typeof field === 'bigint' ? field.toString() : field))

function policyConfig(sponsor: Address) {
  const lifetime = { blockhash: '11111111111111111111111111111111' as Blockhash, lastValidBlockHeight: 0n }
  const reference = compileTransactionMessage(poolTransaction(createNoopSigner(sponsor), lifetime, []))
  return json([reference.configMask, reference.configValues])
}

type Checked = { opensUser: boolean; withoutDeposit: boolean; alias: Address }

const sameBytes = (a: ArrayLike<number>, b: ArrayLike<number>) =>
  a.length === b.length && Array.from(a).every((byte, i) => byte === b[i])

async function checkSponsorable(wire: Uint8Array, sponsor: Address): Promise<Checked> {
  let transaction
  let message
  try {
    transaction = getTransactionDecoder().decode(wire)
    message = getCompiledTransactionMessageDecoder().decode(transaction.messageBytes)
  } catch {
    throw new Refused('not a valid transaction')
  }
  if (message.version !== 1) throw new Refused('only v1 transactions are sponsored')
  if (message.staticAccounts[0] !== sponsor) throw new Refused('the sponsor must be the fee payer')
  const alias = message.staticAccounts[1]
  if (message.header.numSignerAccounts !== 2 || !alias) throw new Refused('exactly one alias must sign')
  const signature = transaction.signatures[alias]
  if (!signature || !(await verifySignature(await getPublicKeyFromAddress(alias), signature, transaction.messageBytes))) {
    throw new Refused('the private account has not signed this transaction')
  }
  if (json([message.configMask, message.configValues]) !== policyConfig(sponsor)) {
    throw new Refused('use the app transaction policy')
  }
  if (message.instructionHeaders.length === 0) throw new Refused('nothing to sponsor')
  const lifetime = { blockhash: message.lifetimeToken as Blockhash, lastValidBlockHeight: 0n }
  const gas = poolTransaction(createNoopSigner(sponsor), lifetime, await buyGas(createNoopSigner(alias), sponsor))
  if (sameBytes(transaction.messageBytes, getCompiledTransactionMessageEncoder().encode(compileTransactionMessage(gas)))) {
    return { opensUser: false, withoutDeposit: false, alias }
  }
  let opensUser = false
  let deposits = false
  let createsUsdcAccount = false
  let locksUsdcAccount = false
  const create = await createAta(createNoopSigner(sponsor), alias, USDC_MINT)
  const lock = lockCloseAuthority(createNoopSigner(alias), await ata(alias, USDC_MINT), (await poolKeys()).pool)
  for (const [i, header] of message.instructionHeaders.entries()) {
    const payload = message.instructionPayloads[i]
    if (!payload) throw new Refused('only pool program instructions are sponsored')
    const program = message.staticAccounts[header.programAccountIndex]
    const accounts = payload.instructionAccountIndices.map((index) => message.staticAccounts[index]).join()
    const is = (expected: Instruction) =>
      sameBytes(payload.instructionData, expected.data ?? []) && accounts === (expected.accounts ?? []).map((meta) => meta.address).join()
    if (program === create.programAddress && !createsUsdcAccount) {
      if (!is(create)) throw new Refused("the sponsor only creates the private account's own USDC account")
      createsUsdcAccount = true
      continue
    }
    if (program === lock.programAddress && !locksUsdcAccount) {
      if (!is(lock)) throw new Refused("the only token instruction sponsored locks the private account's USDC account against closing")
      locksUsdcAccount = true
      continue
    }
    if (program !== POOL_PROGRAM) throw new Refused('only pool program instructions are sponsored')
    const discriminator = Buffer.from(payload.instructionData.subarray(0, 8)).toString('hex')
    if (!SPONSORED.has(discriminator)) throw new Refused('this pool instruction is not sponsored')
    const sponsorAt = payload.instructionAccountIndices.flatMap((account, position) => (account === 0 ? [position] : []))
    const allowed =
      discriminator === OPEN_USER ? [[OPEN_USER_PAYER]] : discriminator === CLOSE_ACCOUNT ? [[], [CLOSE_ACCOUNT_DESTINATION]] : [[]]
    if (!allowed.some((positions) => positions.join() === sponsorAt.join())) {
      throw new Refused('the sponsor may only pay rent for open_user or take rent back from close_account')
    }
    opensUser ||= discriminator === OPEN_USER
    deposits ||= discriminator === DEPOSIT
  }
  if (createsUsdcAccount && !opensUser) throw new Refused("the private account's USDC account is only created with its pool account")
  if (opensUser && !deposits && !createsUsdcAccount) throw new Refused('open the pool account with its first deposit')
  if (createsUsdcAccount !== locksUsdcAccount) {
    throw new Refused("a sponsored USDC account must be locked against closing in the same transaction, so its rent can't be taken back")
  }
  return { opensUser, withoutDeposit: opensUser && !deposits, alias }
}

export function windowed(limit: number, windowMs: number) {
  const entries = new Map<string, [number, number][]>()
  const recent = (key: string, now: number) => (entries.get(key) ?? []).filter(([at]) => now - at < windowMs)
  const used = (key: string, now: number) => recent(key, now).reduce((sum, [, amount]) => sum + amount, 0)
  return {
    fits: (key: string, amount = 1, now = Date.now()) => used(key, now) + amount <= limit,
    add(key: string, amount = 1, now = Date.now()) {
      entries.set(key, [...recent(key, now), [now, amount]])
    },
    prune(now = Date.now()) {
      for (const key of entries.keys()) {
        const left = recent(key, now)
        if (left.length) entries.set(key, left)
        else entries.delete(key)
      }
    },
    size: () => entries.size,
  }
}

export function addressBucket(ip: string): string {
  const v4 = /^(?:::ffff:)?(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1]
  if (v4) return v4
  if (!isIPv6(ip)) return ip
  const [head = '', tail = ''] = ip.toLowerCase().split('::')
  const left = head ? head.split(':') : []
  const right = tail ? tail.split(':') : []
  const groups = [...left, ...Array<string>(Math.max(8 - left.length - right.length, 0)).fill('0'), ...right]
  return `${groups.slice(0, 4).map((group) => Number.parseInt(group || '0', 16).toString(16)).join(':')}::/64`
}

export function clientIp(forwardedFor: string | undefined, remote: string | undefined, trustProxy: boolean): string {
  const viaProxy = trustProxy ? forwardedFor?.split(',').at(-1)?.trim() : undefined
  return viaProxy || remote || 'unknown'
}

export type Kora = (method: string, params: Record<string, unknown>) => Promise<Record<string, unknown>>

const KORA_RPC_ERROR = -32093

export function koraClient(url: string, apiKey: string): Kora {
  return async (method, params) => {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(apiKey ? { 'x-api-key': apiKey } : {}) },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(KORA_TIMEOUT_MS),
    })
    if (!response.ok) throw new Error(`kora ${method}: HTTP ${response.status}`)
    const body = (await response.json()) as { result?: Record<string, unknown>; error?: { code?: number; message?: string } }
    // Kora also answers this after sending, when it can't confirm in time
    if (body.error?.code === KORA_RPC_ERROR) throw new Error(`kora ${method}: ${body.error.message}`)
    if (!body.result) throw new Refused(`kora refused: ${body.error?.message ?? 'no result'}`)
    return body.result
  }
}

type Reply = { status: number; body: Record<string, unknown> }

export function sponsorService(
  kora: Kora,
  sponsor: Address,
  log: (event: string, data: Record<string, unknown>) => void,
) {
  const requests = windowed(LIMITS.perAddressPerMinute, 60_000)
  const aliases = windowed(LIMITS.perAliasPerMinute, 60_000)
  const opens = windowed(LIMITS.openUserPerAddressPerHour, 3_600_000)
  const opensWithoutDeposit = windowed(LIMITS.openUserWithoutDepositPerHour, 3_600_000)
  const send = async (transaction: string, ip: string): Promise<Reply> => {
    const bucket = addressBucket(ip)
    if (!requests.fits(bucket)) return { status: 429, body: { error: 'too many requests' } }
    requests.add(bucket)
    let checked
    try {
      checked = await checkSponsorable(new Uint8Array(Buffer.from(transaction, 'base64')), sponsor)
    } catch (error) {
      return { status: 400, body: { error: error instanceof Refused ? error.message : 'not a valid transaction' } }
    }
    if (!aliases.fits(checked.alias)) return { status: 429, body: { error: 'too many requests for this account' } }
    if (checked.opensUser && !opens.fits(bucket)) {
      return { status: 429, body: { error: 'too many new accounts from this address' } }
    }
    if (checked.withoutDeposit && !opensWithoutDeposit.fits('all')) {
      return { status: 503, body: { error: 'too many new accounts right now, try again later' } }
    }
    const reserve = (sign: 1 | -1) => {
      aliases.add(checked.alias, sign)
      if (checked.opensUser) opens.add(bucket, sign)
      if (checked.withoutDeposit) opensWithoutDeposit.add('all', sign)
    }
    reserve(1)
    try {
      const { signature } = await kora('signAndSendTransaction', { transaction })
      if (typeof signature !== 'string') throw new Error('kora returned no signature')
      return { status: 200, body: { signature } }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      log(error instanceof Refused ? 'sponsor-refused' : 'sponsor-error', { error: message })
      if (error instanceof Refused) reserve(-1)
      return error instanceof Refused ? { status: 400, body: { error: message } } : { status: 502, body: { error: 'sponsor unavailable' } }
    }
  }
  const prune = () => {
    for (const limit of [requests, aliases, opens, opensWithoutDeposit]) limit.prune()
  }
  return { send, prune }
}

export const lowBalanceLamports = (value: string | undefined) => BigInt(value || 500_000_000)

export async function checkBalance(
  balance: () => Promise<bigint>,
  lowLamports: bigint,
  log: (event: string, data: Record<string, unknown>) => void,
) {
  try {
    const lamports = await balance()
    if (lamports < lowLamports) log('sponsor-balance-low', { lamports: lamports.toString(), lowLamports: lowLamports.toString() })
  } catch (error) {
    log('sponsor-balance-unknown', { error: error instanceof Error ? error.message : String(error) })
  }
}
