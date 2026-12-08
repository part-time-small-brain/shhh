import { usdPerUnit } from '@shhh/sdk'

const CENT = 10_000n

export function usd(quoteLots: bigint): string {
  const cents = quoteLots >= 0n ? quoteLots / CENT : -((-quoteLots + CENT - 1n) / CENT)
  return (Number(cents) / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' })
}

export const dollarsText = (quoteLots: bigint) => (Number(quoteLots / CENT) / 100).toFixed(2)
export const usdUp = (quoteLots: bigint) => usd(quoteLots + CENT - 1n)

export const usdExact = (quoteLots: bigint) =>
  (Number(quoteLots) / 1e6).toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 6 })

export const price = (quoteLotsPerBaseLot: bigint, baseLotDecimals: number) =>
  usdPerUnit(quoteLotsPerBaseLot, baseLotDecimals).toLocaleString('en-US', { style: 'currency', currency: 'USD' })

export const size = (baseLots: bigint, baseLotDecimals: number, symbol: string) =>
  `${(Number(baseLots) / 10 ** baseLotDecimals).toString()} ${symbol}`

export const sol = (lamports: bigint) => `${Number(lamports) / 1e9} SOL`

// some wallets reject with a plain object, not an Error
export function errorText(error: unknown): string {
  if (typeof error === 'string') return error
  const message = (error as { message?: unknown } | null)?.message
  return typeof message === 'string' && message ? message : 'no reason given'
}

export function cancelled(error: unknown): boolean {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown }
  return code === 4001 || !message || /user (rejected|denied|declined|cancell?ed)/i.test(String(message))
}

export const short = (value: string) => `${value.slice(0, 4)}…${value.slice(-4)}`

export function parseAmount(text: string, decimals: number): bigint | undefined {
  const fraction = decimals > 0 ? `(?:\\.(\\d{1,${decimals}}))?` : ''
  const match = new RegExp(`^(\\d+)${fraction}$`).exec(text.trim())
  if (!match?.[1]) return undefined
  return BigInt(match[1]) * 10n ** BigInt(decimals) + BigInt((match[2] ?? '').padEnd(decimals, '0') || '0')
}

export function attempt<T>(compute: () => T): T | undefined {
  try {
    return compute()
  } catch {
    return undefined
  }
}
