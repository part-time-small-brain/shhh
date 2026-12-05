import { usdPerUnit } from '@nameless/sdk'

export const BASE_LOT_DECIMALS: Record<string, number> = { SOL: 2, BTC: 4 }

export const usd = (quoteLots: bigint) =>
  (Number(quoteLots / 10_000n) / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' })

export const price = (quoteLotsPerBaseLot: bigint, symbol: string) =>
  usdPerUnit(quoteLotsPerBaseLot, BASE_LOT_DECIMALS[symbol] ?? 0).toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
  })

export const size = (baseLots: bigint, symbol: string) =>
  `${(Number(baseLots) / 10 ** (BASE_LOT_DECIMALS[symbol] ?? 0)).toString()} ${symbol}`

export const short = (value: string) => `${value.slice(0, 4)}…${value.slice(-4)}`

export function parseAmount(text: string, decimals: number): bigint | undefined {
  const match = new RegExp(`^(\\d+)(?:\\.(\\d{1,${decimals}}))?$`).exec(text.trim())
  if (!match?.[1]) return undefined
  return BigInt(match[1]) * 10n ** BigInt(decimals) + BigInt((match[2] ?? '').padEnd(decimals, '0') || '0')
}
