import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { PhoenixAccounts } from '@shhh/sdk'
import { address } from '@solana/kit'
import { afterEach, describe, expect, it } from 'vitest'
import { type Deps, type Env, handler } from './http.ts'

const FEE_PAYER = address('CFupopDymBDnia6zh8vRxY6oKJp8WPaKahv4ooFebyEw')
const GEOFENCED = { COUNTRY_HEADER: 'CF-IPCountry', TRUST_PROXY: '1', WEB_ORIGIN: 'https://app.example' }
const SPONSOR = { ...GEOFENCED, KORA_URL: 'http://kora', KORA_API_KEY: 'key' }
const WORLD_FEE_PAYER = address('4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T')
const PREDICTING = { ...SPONSOR, KORA_WORLD_URL: 'http://kora-world', WORLD_API_KEY: 'world', RPC_URL: 'http://rpc' }
const ok = async () => ({ status: 200, body: { ok: true } })
const predictions = { events: ok, candles: ok, positions: ok, order: ok, trade: ok, swapQuote: ok, swap: ok, setup: ok, prune: () => {} }

const servers: Server[] = []
afterEach(() => servers.splice(0).forEach((server) => server.close()))

function deps(): Deps {
  return {
    sponsor: () => ({ feePayer: FEE_PAYER, send: async () => ({ status: 200, body: { signature: 'sig' } }) }),
    crowds: { 'privacy-cash': { deposits: () => [{ amount: 5n, at: 1 }] }, cloak: { deposits: () => [{ amount: 7n, at: 2 }] } },
    phoenix: async () => ({}) as PhoenixAccounts,
    tvl: async () => ({}),
    health: [],
    candles: (symbol) => (symbol === 'SOL' ? Promise.resolve([]) : undefined),
    predictions: () => ({ feePayer: WORLD_FEE_PAYER, ...predictions }),
  }
}

async function serve(env: Env, using = deps()) {
  const server = createServer(handler(env, using))
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return (path: string, country: string | undefined, init: RequestInit = {}) =>
    fetch(`http://127.0.0.1:${port}${path}`, { ...init, headers: { ...(country ? { 'cf-ipcountry': country } : {}), ...init.headers } })
}

describe('handler', () => {
  it('names the part that stopped in /health, so the monitor alerts', async () => {
    const part = (name: string, alive: boolean) => ({ name, beat() {}, alive: () => alive })
    const get = await serve({}, { ...deps(), health: [part('kora pool', true), part('liquidator', false)] })
    const reply = await get('/health', undefined)
    expect([reply.status, await reply.json()]).toEqual([503, { ok: false, down: ['liquidator'] }])
  })

  it('answers CORS preflights and /health before the geofence', async () => {
    const request = await serve(SPONSOR)
    const preflight = await request('/sponsor', 'US', { method: 'OPTIONS' })
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get('access-control-allow-origin')).toBe('https://app.example')
    expect((await request('/health', 'US')).status).toBe(200)
    expect((await request('/health', undefined)).status).toBe(200)
  })

  it('tells the app no sponsor runs here with a null fee payer, so a stray 404 can never mean that', async () => {
    const request = await serve(GEOFENCED)
    const response = await request('/sponsor', 'DE')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ feePayer: null })
  })

  it.each([
    ['/sponsor', 'GET'],
    ['/phoenix', 'GET'],
    ['/crowd?rail=privacy-cash', 'GET'],
    ['/sponsor', 'POST'],
  ])('answers 451 on %s %s from a blocked or missing country, and serves it elsewhere', async (path, method) => {
    const request = await serve(SPONSOR)
    const body = method === 'POST' ? JSON.stringify({ transaction: 'AA==' }) : null
    for (const country of ['US', 'IR', 'XX', undefined]) {
      const response = await request(path, country, { method, body })
      expect(response.status).toBe(451)
      expect(response.headers.get('access-control-allow-origin')).toBe('https://app.example')
    }
    expect((await request(path, 'DE', { method, body })).status).toBe(200)
  })

  it('answers 503 while a crowd has never loaded, and an empty list once it loaded with no deposits', async () => {
    const request = await serve(GEOFENCED, { ...deps(), crowds: { 'privacy-cash': { deposits: () => undefined }, cloak: { deposits: () => [] } } })
    expect((await request('/crowd?rail=privacy-cash', 'DE')).status).toBe(503)
    expect(await (await request('/crowd?rail=cloak', 'DE')).json()).toMatchObject({ deposits: [] })
  })

  it("serves each rail's crowd, and 404 when no rail is named or for a rail it does not follow", async () => {
    const request = await serve(GEOFENCED)
    expect((await request('/crowd', 'DE')).status).toBe(404)
    expect((await request('/crowd?rail=', 'DE')).status).toBe(404)
    expect(await (await request('/crowd?rail=privacy-cash', 'DE')).json()).toMatchObject({ deposits: [['5', 1]] })
    expect(await (await request('/crowd?rail=cloak', 'DE')).json()).toMatchObject({ deposits: [['7', 2]] })
    expect((await request('/crowd?rail=umbra', 'DE')).status).toBe(404)
    expect((await request('/crowd?rail=constructor', 'DE')).status).toBe(404)
  })

  it.each([
    ['/predictions/sponsor', 'GET'],
    ['/predictions/positions', 'GET'],
    ['/predictions/order', 'GET'],
    ['/predictions/trade', 'POST'],
    ['/predictions/swap', 'POST'],
    ['/predictions/setup', 'POST'],
  ])("answers 451 on %s %s from World's restricted countries that Phoenix allows, which still reach /phoenix", async (path, method) => {
    const request = await serve(PREDICTING)
    const body = method === 'POST' ? JSON.stringify({ transaction: 'AA==' }) : null
    for (const country of ['FR', 'DE', 'JP', 'SG', 'AU', 'TH', 'IN', 'PR', 'US', 'XX', undefined]) {
      expect((await request(path, country, { method, body })).status, String(country)).toBe(451)
    }
    expect((await request('/phoenix', 'FR')).status).toBe(200)
    expect((await request(path, 'BR', { method, body })).status).toBe(200)
  })

  it.each(['/candles?symbol=SOL', '/predictions/events?category=crypto', '/predictions/candles?ticker=KXBTC-1'])(
    'serves the market data at %s to anyone, blocked or not, so the site can be looked at from anywhere',
    async (path) => {
      const request = await serve(PREDICTING)
      for (const country of ['US', 'IN', 'FR', 'XX', undefined]) expect((await request(path, country)).status, String(country)).toBe(200)
      expect((await request(path, 'US', { method: 'POST', body: '{}' })).status).toBe(451)
    },
  )

  it.each(['/candles/', '/%63andles', '/predictions/events/', '/predictions/candles/../order'])('keeps the 451 on look-alikes of the market data paths: %s', async (path) => {
    const request = await serve(PREDICTING)
    expect((await request(path, 'US')).status).toBe(451)
    expect((await request('/candles', 'US', { method: 'HEAD' })).status).toBe(451)
  })

  it('serves predictions only with a World key and its own Kora, telling the app when none runs', async () => {
    const off = await serve(SPONSOR)
    expect(await (await off('/predictions/sponsor', 'BR')).json()).toEqual({ feePayer: null })
    expect((await off('/predictions/order', 'BR')).status).toBe(404)
    const on = await serve(PREDICTING)
    expect(await (await on('/predictions/sponsor', 'BR')).json()).toEqual({ feePayer: WORLD_FEE_PAYER })
    expect((await on('/predictions/trade', 'BR')).status).toBe(404)
    expect((await on('/predictions/unknown', 'BR')).status).toBe(404)
    expect((await on('/predictions/trade', 'BR', { method: 'POST', body: '{}' })).status).toBe(400)
    expect((await on('/predictions/trade', 'BR', { method: 'POST', body: 'x'.repeat(20_000) })).status).toBe(400)
  })

  it('answers 503 while the predictions sponsor connects and 502 when World or Jupiter fail', async () => {
    const starting = await serve(PREDICTING, { ...deps(), predictions: () => undefined })
    expect((await starting('/predictions/order', 'BR')).status).toBe(503)
    const failing = await serve(PREDICTING, {
      ...deps(),
      predictions: () => ({ feePayer: WORLD_FEE_PAYER, ...predictions, order: async () => Promise.reject(new Error('timeout')) }),
    })
    expect((await failing('/predictions/order', 'BR')).status).toBe(502)
  })

  it.each<[Env, string]>([
    [{ WORLD_API_KEY: 'world' }, 'GEOFENCE=off'],
    [{ KORA_WORLD_URL: 'http://kora-world' }, 'GEOFENCE=off'],
    [{ KORA_URL: 'http://kora' }, 'GEOFENCE=off'],
    [{ KORA_API_KEY: 'key', TRUST_PROXY: '1' }, 'GEOFENCE=off'],
    [{ COUNTRY_HEADER: 'CF-IPCountry' }, 'TRUST_PROXY=1'],
    [{ ...SPONSOR, TRUST_PROXY: undefined }, 'TRUST_PROXY=1'],
  ])('refuses to start with %j', (env, reason) => {
    expect(() => handler(env, deps())).toThrow(reason)
  })

  it.each<Env>([{}, { KORA_URL: 'http://kora', KORA_API_KEY: 'key', GEOFENCE: 'off' }, SPONSOR])('starts with %j', (env) => {
    expect(() => handler(env, deps())).not.toThrow()
  })
})
