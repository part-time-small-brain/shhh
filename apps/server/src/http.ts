import type { IncomingMessage, ServerResponse } from 'node:http'
import type { PhoenixAccounts } from '@nameless/sdk'
import type { Address } from '@solana/kit'
import { CROWD_WINDOW_MS, type crowdTracker } from './crowd.ts'
import { blockedRegion } from './geofence.ts'
import type { screen } from './screen.ts'
import { addressBucket, clientIp, type sponsorService, windowed } from './sponsor.ts'

const MAX_BODY_BYTES = 16_384
const SCREENS_PER_MINUTE = 10

export type Env = Record<string, string | undefined>
export type Deps = {
  sponsor: () => (Pick<ReturnType<typeof sponsorService>, 'send'> & { feePayer: Address }) | undefined
  crowds: Record<string, Pick<ReturnType<typeof crowdTracker>, 'deposits'>> | undefined
  phoenix: () => Promise<PhoenixAccounts>
  screen: typeof screen
}

export const sponsoring = (env: Env) => Boolean(env.KORA_URL && env.KORA_API_KEY)

async function readBody(req: IncomingMessage): Promise<string> {
  let body = ''
  for await (const chunk of req) {
    body += chunk
    if (body.length > MAX_BODY_BYTES) throw new Error('body too large')
  }
  return body
}

export function handler(env: Env, deps: Deps) {
  const countryHeader = env.COUNTRY_HEADER?.toLowerCase()
  const rangeKey = env.RANGE_API_KEY
  if (rangeKey && !countryHeader) throw new Error('screening without a geofence would clear every region: set COUNTRY_HEADER')
  if (rangeKey && !env.WEB_ORIGIN) throw new Error('the app screens from the browser, which needs CORS: set WEB_ORIGIN')
  if ((env.KORA_URL || env.KORA_API_KEY) && !countryHeader && env.GEOFENCE !== 'off') {
    throw new Error('sponsoring without a geofence: set COUNTRY_HEADER, or GEOFENCE=off in development')
  }
  if (countryHeader && env.TRUST_PROXY !== '1') {
    throw new Error('COUNTRY_HEADER comes from a proxy: set TRUST_PROXY=1 so limits key on the client, not the proxy')
  }
  if (sponsoring(env) && rangeKey) {
    throw new Error('screening and sponsoring must run as separate deployments: one sees the wallet, the other the private account')
  }
  const cors: Record<string, string> = env.WEB_ORIGIN
    ? { 'access-control-allow-origin': env.WEB_ORIGIN, 'access-control-allow-headers': 'content-type' }
    : {}
  const screens = windowed(SCREENS_PER_MINUTE, 60_000)
  const screenBudget = windowed(Number(env.SCREENS_PER_HOUR ?? 1_000), 3_600_000)
  setInterval(() => {
    screens.prune()
    screenBudget.prune()
  }, 60_000).unref()
  const ipOf = (req: IncomingMessage) => {
    const forwardedFor = req.headers['x-forwarded-for']
    return clientIp(Array.isArray(forwardedFor) ? forwardedFor.join(',') : forwardedFor, req.socket.remoteAddress, env.TRUST_PROXY === '1')
  }

  return async (req: IncomingMessage, res: ServerResponse) => {
    const json = (status: number, body: unknown) =>
      res.writeHead(status, { 'content-type': 'application/json', ...cors }).end(JSON.stringify(body))
    if (req.url === '/health') return json(200, { ok: true })
    if (req.method === 'OPTIONS') return res.writeHead(204, cors).end()
    if (countryHeader && blockedRegion(req.headers[countryHeader])) return json(451, { error: 'not available in your region' })
    if (req.url === '/screen') {
      if (req.method !== 'POST') return json(405, { error: 'method not allowed' })
      if (!rangeKey) return json(503, { error: 'sanctions screening is not configured' })
      const bucket = addressBucket(ipOf(req))
      if (!screens.fits(bucket)) return json(429, { error: 'too many screening requests' })
      if (!screenBudget.fits('all')) return json(503, { error: 'screening budget used up, try again later' })
      screens.add(bucket)
      screenBudget.add('all')
      try {
        const { address: wallet } = JSON.parse(await readBody(req)) as { address?: unknown }
        return json(200, { verdict: await deps.screen(typeof wallet === 'string' ? wallet : '', rangeKey) })
      } catch {
        return json(400, { error: 'send { address }' })
      }
    }
    const [path, query] = (req.url ?? '').split('?')
    if (path === '/crowd' && req.method === 'GET') {
      const rail = new URLSearchParams(query).get('rail') ?? 'privacy-cash'
      const crowd = deps.crowds && Object.hasOwn(deps.crowds, rail) ? deps.crowds[rail] : undefined
      if (!crowd) return json(404, { error: 'not found' })
      return json(200, {
        windowMs: CROWD_WINDOW_MS,
        deposits: crowd.deposits().map(({ amount, at }) => [amount.toString(), at]),
      })
    }
    if (req.url === '/phoenix' && req.method === 'GET') {
      try {
        return json(200, await deps.phoenix())
      } catch {
        return json(502, { error: 'phoenix snapshot unavailable' })
      }
    }
    if (req.url === '/sponsor' && req.method === 'GET' && !sponsoring(env)) return json(200, { feePayer: null })
    if (req.url !== '/sponsor' || !sponsoring(env)) return json(404, { error: 'not found' })
    const sponsor = deps.sponsor()
    if (!sponsor) return json(503, { error: 'sponsor starting' })
    if (req.method === 'GET') return json(200, { feePayer: sponsor.feePayer })
    if (req.method !== 'POST') return json(405, { error: 'method not allowed' })
    try {
      const { transaction } = JSON.parse(await readBody(req)) as { transaction?: unknown }
      if (typeof transaction !== 'string') return json(400, { error: 'send { transaction: base64 }' })
      const { status, body } = await sponsor.send(transaction, ipOf(req))
      return json(status, body)
    } catch {
      return json(400, { error: 'bad request' })
    }
  }
}
