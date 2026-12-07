const URL_BASE = 'https://perp-api.phoenix.trade/v1/candles'
const CANDLES = 96
const REFRESH_MS = 30_000
const SYMBOLS = new Set(['SOL', 'BTC'])

export type Candle = { time: number; open: number; high: number; low: number; close: number }

const isCandle = (value: unknown): value is Candle =>
  typeof value === 'object' && value !== null && ['time', 'open', 'high', 'low', 'close'].every((key) => Number.isFinite((value as Record<string, unknown>)[key]))

export function candleReader(request: typeof fetch = fetch, now = Date.now) {
  const cache = new Map<string, { at: number; candles: Promise<Candle[]> }>()

  async function load(symbol: string): Promise<Candle[]> {
    const response = await request(`${URL_BASE}/${symbol}?timeframe=15m&limit=${CANDLES}`, { signal: AbortSignal.timeout(10_000) })
    const body: unknown = await response.json()
    if (!response.ok || !Array.isArray(body) || !body.every(isCandle)) throw new Error('candles unavailable')
    return body.map(({ time, open, high, low, close }) => ({ time, open, high, low, close }))
  }

  return (symbol: string): Promise<Candle[]> | undefined => {
    if (!SYMBOLS.has(symbol)) return undefined
    const cached = cache.get(symbol)
    if (cached && now() - cached.at < REFRESH_MS) return cached.candles
    const candles = load(symbol)
    cache.set(symbol, { at: now(), candles })
    candles.catch(() => cache.delete(symbol))
    return candles
  }
}
