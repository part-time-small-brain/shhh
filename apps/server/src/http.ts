import type { IncomingMessage, ServerResponse } from 'node:http'
import type { PhoenixAccounts } from '@shhh/sdk'
import type { Address } from '@solana/kit'
import type { candleReader } from './candles.ts'
import { CROWD_WINDOW_MS, type crowdTracker } from './crowd.ts'
import { blockedRegion, WORLD_BLOCKED } from './geofence.ts'
import type { Heartbeat } from './heartbeat.ts'
import type { predictionsService } from './predictions.ts'
import { clientIp, type sponsorService } from './sponsor.ts'
import type { tvlReader } from './tvl.ts'

const MAX_BODY_BYTES = 16_384
const NOT_FOUND = { status: 404, body: { error: 'not found' } }

type Reply = { status: number; body: unknown }

export type Env = Record<string, string | undefined>
export type Deps = {
  sponsor: () => (Pick<ReturnType<typeof sponsorService>, 'send'> & { feePayer: Address }) | undefined
  crowds: Record<string, Pick<ReturnType<typeof crowdTracker>, 'deposits'>> | undefined
  phoenix: () => Promise<PhoenixAccounts>
  candles: ReturnType<typeof candleReader>
  tvl: ReturnType<typeof tvlReader>
  health: readonly Heartbeat[]
  predictions: () => (ReturnType<typeof predictionsService> & { feePayer: Address }) | undefined
}

export const sponsoring = (env: Env) => Boolean(env.KORA_URL && env.KORA_API_KEY)
const BROWSE = new Set(['/candles', '/predictions/events', '/predictions/candles'])
export const predicting = (env: Env) => Boolean(env.KORA_WORLD_URL && env.KORA_API_KEY && env.WORLD_API_KEY && env.RPC_URL)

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
  if ((env.KORA_URL || env.KORA_API_KEY || env.KORA_WORLD_URL || env.WORLD_API_KEY) && !countryHeader && env.GEOFENCE !== 'off') {
    throw new Error('sponsoring without a geofence: set COUNTRY_HEADER, or GEOFENCE=off in development')
  }
  if (countryHeader && env.TRUST_PROXY !== '1') {
    throw new Error('COUNTRY_HEADER comes from a proxy: set TRUST_PROXY=1 so limits key on the client, not the proxy')
  }
  const cors: Record<string, string> = env.WEB_ORIGIN
    ? { 'access-control-allow-origin': env.WEB_ORIGIN, 'access-control-allow-headers': 'content-type' }
    : {}
  const ipOf = (req: IncomingMessage) => {
    const forwardedFor = req.headers['x-forwarded-for']
    return clientIp(Array.isArray(forwardedFor) ? forwardedFor.join(',') : forwardedFor, req.socket.remoteAddress, env.TRUST_PROXY === '1')
  }

  async function predictionsReply(route: string, query: URLSearchParams, req: IncomingMessage): Promise<Reply> {
    if (!predicting(env)) return route === 'GET /predictions/sponsor' ? { status: 200, body: { feePayer: null } } : NOT_FOUND
    const predictions = deps.predictions()
    if (!predictions) return { status: 503, body: { error: 'sponsor starting' } }
    const ip = ipOf(req)
    const posted = async (handle: (transaction: string, ip: string) => Promise<Reply>): Promise<Reply> => {
      let transaction
      try {
        transaction = (JSON.parse(await readBody(req)) as { transaction?: unknown }).transaction
      } catch {
        return { status: 400, body: { error: 'bad request' } }
      }
      return typeof transaction === 'string' ? handle(transaction, ip) : { status: 400, body: { error: 'send { transaction: base64 }' } }
    }
    const routes: Record<string, () => Promise<Reply>> = {
      'GET /predictions/sponsor': async () => ({ status: 200, body: { feePayer: predictions.feePayer } }),
      'GET /predictions/events': () => predictions.events(query, ip),
      'GET /predictions/candles': () => predictions.candles(query, ip),
      'GET /predictions/positions': () => predictions.positions(query, ip),
      'GET /predictions/order': () => predictions.order(query, ip),
      'POST /predictions/trade': () => posted(predictions.trade),
      'GET /predictions/swap': () => predictions.swapQuote(query, ip),
      'POST /predictions/swap': () => posted(predictions.swap),
      'POST /predictions/setup': () => posted(predictions.setup),
    }
    const handle = Object.hasOwn(routes, route) ? routes[route] : undefined
    if (!handle) return NOT_FOUND
    return handle().catch(() => ({ status: 502, body: { error: 'upstream unavailable' } }))
  }

  return async (req: IncomingMessage, res: ServerResponse) => {
    const json = (status: number, body: unknown) =>
      res.writeHead(status, { 'content-type': 'application/json', ...cors }).end(JSON.stringify(body))
    if (req.url === '/health') {
      const down = deps.health.filter((part) => !part.alive()).map((part) => part.name)
      return down.length ? json(503, { ok: false, down }) : json(200, { ok: true })
    }
    if (req.method === 'OPTIONS') return res.writeHead(204, cors).end()
    const [path = '', query] = (req.url ?? '').split('?')
    const world = path.startsWith('/predictions/')
    const browsing = req.method === 'GET' && BROWSE.has(path)
    if (countryHeader && !browsing && blockedRegion(req.headers[countryHeader], world ? WORLD_BLOCKED : undefined)) {
      return json(451, { error: 'not available in your region' })
    }
    if (world) {
      const { status, body } = await predictionsReply(`${req.method} ${path}`, new URLSearchParams(query), req)
      return json(status, body)
    }
    if (path === '/crowd' && req.method === 'GET') {
      const rail = new URLSearchParams(query).get('rail') ?? ''
      const crowd = deps.crowds && Object.hasOwn(deps.crowds, rail) ? deps.crowds[rail] : undefined
      if (!crowd) return json(404, { error: 'not found' })
      const deposits = crowd.deposits()
      if (!deposits) return json(503, { error: 'crowd loading' })
      return json(200, {
        windowMs: CROWD_WINDOW_MS,
        deposits: deposits.map(({ amount, at }) => [amount.toString(), at]),
      })
    }
    if (req.url === '/phoenix' && req.method === 'GET') {
      try {
        return json(200, await deps.phoenix())
      } catch {
        return json(502, { error: 'phoenix snapshot unavailable' })
      }
    }
    if (path === '/tvl' && req.method === 'GET') {
      return deps.tvl().then(
        (body) => json(200, body),
        () => json(502, { error: 'pool sizes unavailable' }),
      )
    }
    if (path === '/candles' && req.method === 'GET') {
      const candles = deps.candles(new URLSearchParams(query).get('symbol') ?? '')
      if (!candles) return json(404, { error: 'not found' })
      return candles.then(
        (body) => json(200, body),
        () => json(502, { error: 'candles unavailable' }),
      )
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
