export type Deposit = { amount: bigint; at: number }
export type Level = 'green' | 'yellow' | 'red'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const MIN_AGE_MS = 10 * MINUTE
const GREEN_BITS = 7
const YELLOW_BITS = 4

export type ChunkInput = {
  gross: bigint
  arrivesAt: number
  depositAt: number
  ownDeposit: bigint
  sameToken: boolean
  sharedProvider: boolean
  windowMs: number
  fee: (gross: bigint) => bigint
  // set for a plan's total: only deposits up to it could have paid these payouts, and it replaces the one-fee check
  upTo?: bigint
}

export function similarDeposits(chunk: Pick<ChunkInput, 'gross' | 'arrivesAt' | 'windowMs' | 'upTo'>, deposits: readonly Deposit[]): number {
  return deposits.filter(
    (deposit) =>
      deposit.amount >= chunk.gross &&
      (chunk.upTo === undefined || deposit.amount <= chunk.upTo) &&
      deposit.at <= chunk.arrivesAt - MIN_AGE_MS &&
      deposit.at >= chunk.arrivesAt - chunk.windowMs,
  ).length
}

export function chunkBits(chunk: ChunkInput, deposits: readonly Deposit[]): number {
  const candidates = similarDeposits(chunk, deposits)
  const gap = chunk.gross > chunk.ownDeposit ? chunk.gross - chunk.ownDeposit : chunk.ownDeposit - chunk.gross
  if (chunk.sharedProvider || (chunk.upTo === undefined && gap <= chunk.fee(chunk.ownDeposit))) return 0
  let bits = candidates > 1 ? Math.log2(candidates) : 0
  const waited = chunk.arrivesAt - chunk.depositAt
  if (waited < HOUR) bits -= 4
  else if (waited < 24 * HOUR) bits -= 2
  if (chunk.sameToken) bits -= 1
  return Math.max(0, bits)
}

export function level(bits: number): Level {
  if (bits >= GREEN_BITS) return 'green'
  return bits >= YELLOW_BITS ? 'yellow' : 'red'
}
