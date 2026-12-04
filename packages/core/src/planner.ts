export type PrivacyLevel = 'fast' | 'balanced' | 'max'

export interface RailTerms {
  feeBps: bigint
  fixedFee: bigint
  minWithdrawal: bigint
}

export interface Chunk {
  amount: bigint
  gross: bigint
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
  const budget = deposit - n * rail.fixedFee - ceilDiv(deposit * rail.feeBps, BPS)
  const smallestChunk = roundDown((budget * FUNDED_SHARE_BPS[0]) / BPS / (2n * n - 1n))
  if (smallestChunk < rail.minWithdrawal) throw new Error(`deposit too small for ${level}`)

  const target = (budget * between(FUNDED_SHARE_BPS, random)) / BPS
  const weights = Array.from({ length: count }, () => between([BPS, 2n * BPS], random))
  const totalWeight = weights.reduce((a, b) => a + b)
  let atMs = 0
  return weights.map((weight) => {
    atMs += gapMs[0] + Math.floor(random() * (gapMs[1] - gapMs[0]))
    const amount = roundDown((target * weight) / totalWeight)
    return { amount, gross: grossFor(amount, rail), atMs }
  })
}

function grossFor(amount: bigint, rail: RailTerms): bigint {
  const received = (gross: bigint) => gross - (gross * rail.feeBps) / BPS - rail.fixedFee
  let gross = ceilDiv((amount + rail.fixedFee) * BPS, BPS - rail.feeBps)
  while (received(gross - 1n) >= amount) gross--
  return gross
}

function roundDown(amount: bigint): bigint {
  const step = 10n ** BigInt(Math.max(amount.toString().length - 2, 0))
  return amount - (amount % step)
}

function between([low, high]: [bigint, bigint], random: () => number): bigint {
  return low + BigInt(Math.floor(random() * Number(high - low)))
}

function ceilDiv(a: bigint, b: bigint): bigint {
  return (a + b - 1n) / b
}

function secureRandom(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0]! / 2 ** 32
}
