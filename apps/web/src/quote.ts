import { type Chunk, type ChunkInput, chunkBits, type Deposit, depositCeiling, grossFor, similarDeposits, planFunding, type PrivacyLevel, type RailTerms } from '@shhh/core'
import { planMagicBlock, type RailId, type RailToken } from '@shhh/rails'
import type { Connection } from '@solana/web3.js'
import { SERVER_URL, SHARED_RPC_REASON } from './config.ts'
import { PAYS_OUT_ITSELF } from './plans.ts'
import { RAILS } from './rails.ts'

type Crowd = { windowMs: number; deposits: Deposit[] }
export type Quote = { rail: RailId; terms: RailTerms; crowd: Crowd | undefined }
export type Plan = { id: string; rail: RailId; deposit: bigint; chunks: Chunk[]; terms: RailTerms; bits?: number[] | undefined; similar?: number | undefined; sharedRpc?: string | undefined }

async function readCrowd(rail: RailId): Promise<Crowd> {
  const response = await fetch(`${SERVER_URL}/crowd?rail=${rail}`)
  if (response.status === 503) throw new Error('crowd data still loading on the server, try again in a few minutes')
  if (!response.ok) throw new Error(`crowd data unavailable (${response.status})`)
  const body = (await response.json()) as { windowMs: number; deposits: [string, number][] }
  return { windowMs: body.windowMs, deposits: body.deposits.map(([amount, at]) => ({ amount: BigInt(amount), at })) }
}

export async function readQuote(rail: RailId, recipient: Connection, token: RailToken, scored = true): Promise<Quote> {
  const [terms, crowd] = await Promise.all([RAILS[rail].terms(recipient, token), scored ? readCrowd(rail) : undefined])
  return { rail, terms, crowd }
}

export function quotedPlan({ rail, terms, crowd }: Quote, amount: bigint, chunks: Chunk[], sharedRpc: string | undefined): Plan {
  const gross = (chunk: Chunk) => grossFor(chunk.amount, terms.fee)
  const deposit = PAYS_OUT_ITSELF[rail] ? chunks.reduce((sum, chunk) => sum + gross(chunk), 0n) : amount
  const now = Date.now()
  const scored = (input: Pick<ChunkInput, 'gross' | 'arrivesAt' | 'upTo'>) =>
    chunkBits({ depositAt: now, ownDeposit: deposit, sameToken: true, sharedProvider: Boolean(sharedRpc), windowMs: crowd!.windowMs, fee: terms.fee, ...input }, crowd!.deposits)
  const total = { gross: chunks.reduce((sum, chunk) => sum + gross(chunk), 0n), arrivesAt: now + Math.min(...chunks.map((chunk) => chunk.atMs)), upTo: depositCeiling(chunks, terms) }
  const bits = crowd && [...chunks.map((chunk) => scored({ gross: gross(chunk), arrivesAt: now + chunk.atMs })), ...(PAYS_OUT_ITSELF[rail] ? [] : [scored(total)])]
  const similar = crowd && (PAYS_OUT_ITSELF[rail] ? 0 : similarDeposits({ ...total, windowMs: crowd.windowMs }, crowd.deposits))
  return { id: crypto.randomUUID(), rail, deposit, chunks, terms, bits, similar, sharedRpc }
}

export function fundingPlan(quote: Quote, deposit: bigint, speed: PrivacyLevel): Plan | string {
  try {
    return quotedPlan(quote, deposit, quote.rail === 'magicblock' ? planMagicBlock(deposit, speed) : planFunding(deposit, speed, quote.terms), SHARED_RPC_REASON)
  } catch {
    return 'This amount is too small for this speed'
  }
}

export function assertStillQuoted(plan: Plan, now: RailTerms) {
  for (const { amount } of plan.chunks) {
    if (amount < now.minWithdrawal || grossFor(amount, now.fee) > grossFor(amount, plan.terms.fee)) {
      throw new Error('the fees changed since you looked, so nothing was sent. Check the new ones and start again')
    }
  }
}
