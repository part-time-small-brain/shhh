const URL_PROTOCOLS = 'https://www.shieldedsol.com/api/v1/protocols'
const REFRESH_MS = 10 * 60_000
const RETRY_MS = 60_000
const USDC_POOLS: Record<string, { protocol: string; asset: string }> = {
  'privacy-cash': { protocol: 'privacy-cash', asset: 'USDC' },
  cloak: { protocol: 'cloak', asset: 'USDC' },
  nimbus: { protocol: 'umbra', asset: 'USDC (V2)' },
  magicblock: { protocol: 'magicblock', asset: 'USDC' },
}

type Protocol = { id?: unknown; pools?: { asset?: unknown; usd?: unknown }[] }

export function tvlReader(request: typeof fetch = fetch, now = Date.now) {
  let cached: { at: number; pools: Promise<Record<string, number>> } | undefined

  async function load(): Promise<Record<string, number>> {
    const response = await request(URL_PROTOCOLS, { signal: AbortSignal.timeout(10_000) })
    const body = (await response.json()) as { protocols?: Protocol[] }
    if (!response.ok || !Array.isArray(body.protocols)) throw new Error('pool sizes unavailable')
    const found = Object.entries(USDC_POOLS).flatMap(([rail, { protocol, asset }]) => {
      const usd = body.protocols!.find(({ id }) => id === protocol)?.pools?.find((pool) => pool.asset === asset)?.usd
      return typeof usd === 'number' && Number.isFinite(usd) ? [[rail, usd] as const] : []
    })
    return Object.fromEntries(found)
  }

  return (): Promise<Record<string, number>> => {
    if (cached && now() - cached.at < REFRESH_MS) return cached.pools
    const pools = load()
    cached = { at: now(), pools }
    pools.catch(() => (cached = { at: now() - REFRESH_MS + RETRY_MS, pools }))
    return pools
  }
}
