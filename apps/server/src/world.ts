const WORLD_API = 'https://api.world.xyz/api/v1'
const WORLD_ORDER_API = 'https://quote-api.world.xyz'
const LANDER_URL = 'https://lander.world.xyz'
const JUPITER_API = 'https://api.jup.ag/swap/v2'
const TIMEOUT_MS = 15_000
const REFUSED = [401, 403, 429]

export type Upstream = { status: number; body: Record<string, unknown> }
type Log = (event: string, data: Record<string, unknown>) => void
type Get = (path: string, params?: Record<string, string>) => Promise<Upstream>

function getter(base: string, apiKey: string | undefined, http: typeof fetch, log: Log = () => {}): Get {
  return async (path, params = {}) => {
    const response = await http(`${base}${path}?${new URLSearchParams(params)}`, {
      headers: apiKey ? { 'x-api-key': apiKey } : {},
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (REFUSED.includes(response.status)) log('upstream-refused', { host: new URL(base).host, status: response.status })
    const body = (await response.json().catch(() => ({}))) as Record<string, unknown>
    return { status: response.status, body }
  }
}

export function worldApi(apiKey: string, http: typeof fetch = fetch, log?: Log) {
  const metadata = getter(WORLD_API, apiKey, http, log)
  return {
    events: (params: Record<string, string>) => metadata('/events', params),
    market: (mint: string) => metadata(`/market/by-mint/${encodeURIComponent(mint)}`),
    candles: (ticker: string, params: Record<string, string>) => metadata(`/market/${encodeURIComponent(ticker)}/candlesticks`, params),
    event: (ticker: string) => metadata(`/event/${encodeURIComponent(ticker)}`),
    positions: (wallet: string) => metadata('/positions', { wallet }),
    order: (params: Record<string, string>) => getter(WORLD_ORDER_API, apiKey, http, log)('/order', params),
    async land(transaction: string): Promise<string> {
      const response = await http(LANDER_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': apiKey },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'sendTransaction', params: [transaction, { encoding: 'base64', skipPreflight: true }] }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
      if (REFUSED.includes(response.status)) log?.('upstream-refused', { host: new URL(LANDER_URL).host, status: response.status })
      const body = (await response.json().catch(() => ({}))) as { result?: unknown; error?: { message?: string } }
      if (typeof body.result !== 'string') throw new Error(`lander: ${body.error?.message ?? `HTTP ${response.status}`}`)
      return body.result
    },
  }
}

export type World = ReturnType<typeof worldApi>

export function jupiterApi(apiKey: string | undefined, http: typeof fetch = fetch, log?: Log) {
  return { build: (params: Record<string, string>) => getter(JUPITER_API, apiKey, http, log)('/build', params) }
}

export type Jupiter = ReturnType<typeof jupiterApi>
