import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { PhoenixAccounts } from '@nameless/sdk'
import { address } from '@solana/kit'
import { afterEach, describe, expect, it } from 'vitest'
import { type Deps, type Env, handler } from './http.ts'

const FEE_PAYER = address('CFupopDymBDnia6zh8vRxY6oKJp8WPaKahv4ooFebyEw')
const GEOFENCED = { COUNTRY_HEADER: 'CF-IPCountry', TRUST_PROXY: '1', WEB_ORIGIN: 'https://app.example' }
const SPONSOR = { ...GEOFENCED, KORA_URL: 'http://kora', KORA_API_KEY: 'key' }

const servers: Server[] = []
afterEach(() => servers.splice(0).forEach((server) => server.close()))

function deps(): Deps {
  return {
    sponsor: () => ({ feePayer: FEE_PAYER, send: async () => ({ status: 200, body: { signature: 'sig' } }) }),
    crowds: { 'privacy-cash': { deposits: () => [{ amount: 5n, at: 1 }] }, cloak: { deposits: () => [{ amount: 7n, at: 2 }] } },
    phoenix: async () => ({}) as PhoenixAccounts,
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

  it.each<[Env, string]>([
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
