export type PrivacyLevel = 'fast' | 'balanced' | 'max'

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
  fast: { chunks: 1, gapMs: [0, 0] },
  balanced: { chunks: 3, gapMs: [2 * MINUTE, 8 * MINUTE] },
  max: { chunks: 5, gapMs: [30 * MINUTE, 90 * MINUTE] },
}
const BPS = 10_000n
const FUNDED_SHARE_BPS: [bigint, bigint] = [8_000n, 9_500n]

export function planFunding(deposit: bigint, level: PrivacyLevel, rail: RailTerms, random = secureRandom): Chunk[] {
  const { chunks: count, gapMs } = LEVELS[level]
  const n = BigInt(count)
  const budget = deposit - rail.fee(deposit) - (n - 1n) * (rail.fee(0n) + 1n)
  const smallestChunk = roundDown((budget * FUNDED_SHARE_BPS[0]) / BPS / (2n * n - 1n))
  if (smallestChunk < rail.minWithdrawal) throw new Error(`deposit too small for ${level}`)

  const target = (budget * between(FUNDED_SHARE_BPS, random)) / BPS
  const weights = Array.from({ length: count }, () => between([BPS, 2n * BPS], random))
  const totalWeight = weights.reduce((a, b) => a + b)
  let atMs = 0
  return weights.map((weight) => {
    atMs += gapMs[0] + Math.floor(random() * (gapMs[1] - gapMs[0]))
    const amount = roundDown((target * weight) / totalWeight)
    return { amount, atMs }
  })
}

export function grossFor(amount: bigint, fee: RailTerms['fee']): bigint {
  let gross = amount
  for (let step = 0; step < 64; step++) {
    if (amount + fee(gross) === gross) return gross
    gross = amount + fee(gross)
  }
  throw new Error(`rail fee does not settle for ${amount}`)
}

function roundDown(amount: bigint): bigint {
  const step = 10n ** BigInt(Math.max(amount.toString().length - 2, 0))
  return amount - (amount % step)
}

function between([low, high]: [bigint, bigint], random: () => number): bigint {
  return low + BigInt(Math.floor(random() * Number(high - low)))
}

function secureRandom(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0]! / 2 ** 32
}
