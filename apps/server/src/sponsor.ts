import { POOL_PROGRAM } from '@nameless/sdk'
import { type Address, getCompiledTransactionMessageDecoder, getTransactionDecoder } from '@solana/kit'
import vectors from '../../../testdata/vectors.json' with { type: 'json' }

const OPEN_USER = vectors.discriminators.open_user
const SPONSORED = new Set([
  OPEN_USER,
  vectors.discriminators.deposit,
  vectors.discriminators.withdraw,
  vectors.discriminators.place_market_order,
])
const OPEN_USER_PAYER = 1

export class Refused extends Error {}

export function checkSponsorable(wire: Uint8Array, sponsor: Address): { opensUser: boolean } {
  const message = getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(wire).messageBytes)
  if (message.version !== 1) throw new Refused('only v1 transactions are sponsored')
  if (message.staticAccounts[0] !== sponsor) throw new Refused('the sponsor must be the fee payer')
  if (message.instructionHeaders.length === 0) throw new Refused('empty transaction')
  let opensUser = false
  for (const [i, header] of message.instructionHeaders.entries()) {
    const payload = message.instructionPayloads[i]
    if (!payload || message.staticAccounts[header.programAccountIndex] !== POOL_PROGRAM) {
      throw new Refused('only pool program instructions are sponsored')
    }
    const discriminator = Buffer.from(payload.instructionData.subarray(0, 8)).toString('hex')
    if (!SPONSORED.has(discriminator)) throw new Refused('this pool instruction is not sponsored')
    const sponsorAt = payload.instructionAccountIndices.flatMap((account, position) => (account === 0 ? [position] : []))
    const allowed = discriminator === OPEN_USER ? [OPEN_USER_PAYER] : []
    if (sponsorAt.join() !== allowed.join()) throw new Refused('the sponsor may only pay rent for open_user')
    opensUser ||= discriminator === OPEN_USER
  }
  return { opensUser }
}

export function limiter(max: number, windowMs: number) {
  const hits = new Map<string, number[]>()
  return (key: string, now = Date.now()) => {
    const recent = (hits.get(key) ?? []).filter((at) => now - at < windowMs)
    if (recent.length >= max) {
      hits.set(key, recent)
      return false
    }
    hits.set(key, [...recent, now])
    return true
  }
}

export type Kora = (method: string, params: Record<string, unknown>) => Promise<Record<string, unknown>>

export function koraClient(url: string, apiKey: string): Kora {
  return async (method, params) => {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': apiKey },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })
    if (!response.ok) throw new Error(`kora ${method}: HTTP ${response.status}`)
    const body = (await response.json()) as { result?: Record<string, unknown>; error?: { message?: string } }
    if (!body.result) throw new Refused(`kora refused: ${body.error?.message ?? 'no result'}`)
    return body.result
  }
}

const OPEN_USER_PER_IP_PER_HOUR = 3
const REQUESTS_PER_IP_PER_MINUTE = 30

export function sponsorService(kora: Kora, sponsor: Address) {
  const requests = limiter(REQUESTS_PER_IP_PER_MINUTE, 60_000)
  const opens = limiter(OPEN_USER_PER_IP_PER_HOUR, 3_600_000)
  return async (transaction: string, ip: string): Promise<{ status: number; body: Record<string, unknown> }> => {
    if (!requests(ip)) return { status: 429, body: { error: 'too many requests' } }
    try {
      const { opensUser } = checkSponsorable(new Uint8Array(Buffer.from(transaction, 'base64')), sponsor)
      if (opensUser && !opens(ip)) return { status: 429, body: { error: 'too many new accounts from this address' } }
      const { signature } = await kora('signAndSendTransaction', { transaction })
      return { status: 200, body: { signature } }
    } catch (error) {
      if (error instanceof Refused) return { status: 400, body: { error: error.message } }
      return { status: 400, body: { error: 'not a valid transaction' } }
    }
  }
}
