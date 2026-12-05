import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { PhoenixAccounts } from '@nameless/sdk'
import { address } from '@solana/kit'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type Deps, type Env, handler } from './http.ts'

const WALLET = '97rSMQUukMDjA7PYErccyx7ZxbHvSDaeXp2ig5BwSrTf'
const FEE_PAYER = address('CFupopDymBDnia6zh8vRxY6oKJp8WPaKahv4ooFebyEw')
const GEOFENCED = { COUNTRY_HEADER: 'CF-IPCountry', TRUST_PROXY: '1', WEB_ORIGIN: 'https://app.example' }
const SPONSOR = { ...GEOFENCED, KORA_URL: 'http://kora', KORA_API_KEY: 'key' }
const SCREENING = { ...GEOFENCED, RANGE_API_KEY: 'range', WEB_ORIGIN: 'https://app.example' }

const servers: Server[] = []
afterEach(() => servers.splice(0).forEach((server) => server.close()))

function deps(): Deps {
  return {
    sponsor: () => ({ feePayer: FEE_PAYER, send: async () => ({ status: 200, body: { signature: 'sig' } }) }),
    crowds: { 'privacy-cash': { deposits: () => [{ amount: 5n, at: 1 }] }, cloak: { deposits: () => [{ amount: 7n, at: 2 }] } },
    phoenix: async () => ({}) as PhoenixAccounts,
    screen: vi.fn(async () => 'clear' as const),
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

const screenFrom = (ip: string) => ({ method: 'POST', headers: { 'x-forwarded-for': ip }, body: JSON.stringify({ address: WALLET }) })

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
    ['/crowd', 'GET'],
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

  it("serves each rail's crowd, Privacy Cash's when no rail is named, and 404 for a rail it does not follow", async () => {
    const request = await serve(GEOFENCED)
    expect(await (await request('/crowd', 'DE')).json()).toMatchObject({ deposits: [['5', 1]] })
    expect(await (await request('/crowd?rail=privacy-cash', 'DE')).json()).toMatchObject({ deposits: [['5', 1]] })
    expect(await (await request('/crowd?rail=cloak', 'DE')).json()).toMatchObject({ deposits: [['7', 2]] })
    expect((await request('/crowd?rail=umbra', 'DE')).status).toBe(404)
    expect((await request('/crowd?rail=constructor', 'DE')).status).toBe(404)
  })

  it('geofences /screen before calling Range', async () => {
    const using = deps()
    const request = await serve(SCREENING, using)
    expect((await request('/screen', 'CU', screenFrom('1.1.1.1'))).status).toBe(451)
    expect(using.screen).not.toHaveBeenCalled()
    expect(await (await request('/screen', 'DE', screenFrom('1.1.1.1'))).json()).toEqual({ verdict: 'clear' })
    expect(using.screen).toHaveBeenCalledWith(WALLET, 'range')
  })

  it('answers 429 after 10 screenings a minute from one client IP, not from the next', async () => {
    const request = await serve(SCREENING)
    for (let i = 0; i < 10; i++) expect((await request('/screen', 'DE', screenFrom('1.1.1.1'))).status).toBe(200)
    expect((await request('/screen', 'DE', screenFrom('1.1.1.1'))).status).toBe(429)
    expect((await request('/screen', 'DE', screenFrom('2.2.2.2'))).status).toBe(200)
  })

  it('answers 503 once the hourly screening budget is spent, across every IP', async () => {
    const using = deps()
    const request = await serve({ ...SCREENING, SCREENS_PER_HOUR: '2' }, using)
    expect((await request('/screen', 'DE', screenFrom('1.1.1.1'))).status).toBe(200)
    expect((await request('/screen', 'DE', screenFrom('2.2.2.2'))).status).toBe(200)
    expect((await request('/screen', 'DE', screenFrom('3.3.3.3'))).status).toBe(503)
    expect(using.screen).toHaveBeenCalledTimes(2)
  })

  it('answers 503 without a Range key and never screens', async () => {
    const using = deps()
    const request = await serve(GEOFENCED, using)
    expect((await request('/screen', 'DE', screenFrom('1.1.1.1'))).status).toBe(503)
    expect(using.screen).not.toHaveBeenCalled()
  })

  it.each<[Env, string]>([
    [{ RANGE_API_KEY: 'range' }, 'set COUNTRY_HEADER'],
    [{ RANGE_API_KEY: 'range', GEOFENCE: 'off' }, 'set COUNTRY_HEADER'],
    [{ KORA_URL: 'http://kora' }, 'GEOFENCE=off'],
    [{ KORA_API_KEY: 'key', TRUST_PROXY: '1' }, 'GEOFENCE=off'],
    [{ COUNTRY_HEADER: 'CF-IPCountry' }, 'TRUST_PROXY=1'],
    [{ ...SPONSOR, TRUST_PROXY: undefined }, 'TRUST_PROXY=1'],
    [{ ...SPONSOR, RANGE_API_KEY: 'range' }, 'separate deployments'],
    [{ ...SCREENING, WEB_ORIGIN: undefined }, 'set WEB_ORIGIN'],
  ])('refuses to start with %j', (env, reason) => {
    expect(() => handler(env, deps())).toThrow(reason)
  })

  it.each<Env>([{}, { KORA_URL: 'http://kora', KORA_API_KEY: 'key', GEOFENCE: 'off' }, SPONSOR, SCREENING])('starts with %j', (env) => {
    expect(() => handler(env, deps())).not.toThrow()
  })
})
