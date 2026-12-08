export type PrivacyLevel = 'fast' | 'max'

export interface RailTerms {
  minWithdrawal: bigint
  fee(gross: bigint): bigint
}

export interface Chunk {
  amount: bigint
  // ms after the rail deposit lands
  atMs: number
}

const MINUTE = 60_000
const LEVELS: Record<PrivacyLevel, { chunks: number; gapMs: [number, number] }> = {
  fast: { chunks: 1, gapMs: [MINUTE, 3 * MINUTE] },
  max: { chunks: 5, gapMs: [30 * MINUTE, 90 * MINUTE] },
}
const SWEEP_DELAY_MS: [number, number] = [10 * MINUTE, 60 * MINUTE]
const BPS = 10_000n
const FUNDED_SHARE_BPS: [bigint, bigint] = [9_940n, 9_995n]

export function planFunding(deposit: bigint, level: PrivacyLevel, rail: RailTerms, random = secureRandom): Chunk[] {
  const { chunks: count, gapMs } = LEVELS[level]
  const n = BigInt(count)
  // a quarter of a fixed fee per payment covers a fee rise before it is sent; a lone payment also stays a fee away from the deposit
  const budget = deposit - rail.fee(deposit) - (n - 1n) * (rail.fee(0n) + 1n) - (n * rail.fee(0n)) / 4n - (n === 1n ? rail.fee(deposit) + 1n : 0n)
  const smallestChunk = roundDown((budget * FUNDED_SHARE_BPS[0]) / BPS / (2n * n - 1n))
  if (smallestChunk < smallestWithdrawal(rail)) throw new Error(`deposit too small for ${level}`)

  const target = (budget * between(FUNDED_SHARE_BPS, random)) / BPS
  const weights = Array.from({ length: count }, () => between([BPS, 2n * BPS], random))
  const totalWeight = weights.reduce((a, b) => a + b)
  let atMs = 0
  return weights.map((weight) => {
    atMs += delay(gapMs, random)
    const amount = roundDown((target * weight) / totalWeight)
    return { amount, atMs }
  })
}

// the largest deposit planFunding could have turned into these payouts
export function depositCeiling(chunks: readonly Chunk[], rail: RailTerms): bigint {
  const gross = chunks.reduce((total, chunk) => total + grossFor(chunk.amount, rail.fee), 0n)
  const n = BigInt(chunks.length)
  return (gross * BPS * 100n) / (FUNDED_SHARE_BPS[0] * 99n) + 2n * rail.fee(gross) + 2n * n * (rail.fee(0n) + 1n)
}

export function planSweep(balance: bigint, rail: RailTerms, afterMs: number, random = secureRandom): Chunk | undefined {
  const amount = roundDown(balance - rail.fee(balance))
  if (amount < smallestWithdrawal(rail)) return undefined
  return { amount, atMs: afterMs + delay(SWEEP_DELAY_MS, random) }
}

export function grossFor(amount: bigint, fee: RailTerms['fee']): bigint {
  let gross = amount
  for (let step = 0; step < 64; step++) {
    if (amount + fee(gross) === gross) return gross
    gross = amount + fee(gross)
  }
  throw new Error(`rail fee does not settle for ${amount}`)
}

function smallestWithdrawal(rail: RailTerms): bigint {
  return rail.minWithdrawal > 1n ? rail.minWithdrawal : 1n
}

function roundDown(amount: bigint): bigint {
  const step = 10n ** BigInt(Math.max(amount.toString().length - 3, 0))
  return amount - (amount % step)
}

function between([low, high]: [bigint, bigint], random: () => number): bigint {
  return low + BigInt(Math.floor(random() * Number(high - low)))
}

function delay([low, high]: [number, number], random: () => number): number {
  return low + Math.floor(random() * (high - low))
}

function secureRandom(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0]! / 2 ** 32
}
