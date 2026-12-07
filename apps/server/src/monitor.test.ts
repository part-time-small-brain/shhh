import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { address, getBase16Encoder } from '@solana/kit'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import vectors from '../../../testdata/vectors.json' with { type: 'json' }
import { type MonitorConfig, monitor, type Reads } from './monitor.ts'

const SPONSOR = address('4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T')
const LIQUIDATOR = address('CFupopDymBDnia6zh8vRxY6oKJp8WPaKahv4ooFebyEw')
const HOOK = 'https://api.telegram.org/botTOKEN/sendMessage?chat_id=1'
const HEALTH = 'https://api.example/health'
const SOL = 1_000_000_000n
const CONFIG: MonitorConfig = {
  webhookUrl: HOOK,
  health: [],
  stateFile: undefined,
  watched: [
    { role: 'Pool sponsor', account: SPONSOR, lowLamports: SOL / 2n },
    { role: 'Liquidator', account: LIQUIDATOR, lowLamports: SOL / 20n },
  ],
}

function pool({ insurance = 0n, paused = false } = {}) {
  const data = new Uint8Array(vectors.accounts.Pool.size)
  data.set(getBase16Encoder().encode(vectors.accounts.Pool.discriminator))
  const view = new DataView(data.buffer)
  const offset = (name: string) => Number(vectors.accounts.Pool.fields.find(([field]) => field === name)?.[2])
  view.setBigInt64(offset('insurance'), insurance, true)
  view.setUint8(offset('paused'), paused ? 1 : 0)
  return data
}

type Step = { sponsor?: bigint | Error; pool?: Uint8Array | Error; health?: () => Promise<Response>; hook?: () => Response }

function run(steps: Step[], config = CONFIG, minutesPerTick = 1) {
  let step: Step = {}
  const posted: Record<string, unknown>[] = []
  const logs: [string, Record<string, unknown>][] = []
  const value = <T>(x: T | Error) => (x instanceof Error ? Promise.reject(x) : Promise.resolve(x))
  const reads: Reads = {
    balance: (account) => value(account === SPONSOR ? (step.sponsor ?? SOL) : SOL),
    pool: () => value(step.pool ?? pool()),
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === HEALTH) return (step.health ?? (async () => Response.json({ ok: true })))()
      posted.push(JSON.parse(String(init?.body)))
      return step.hook?.() ?? new Response('ok')
    }),
  )
  const tick = monitor(reads, config, (event, data) => logs.push([event, data]))
  return {
    posted,
    logs,
    texts: () => posted.map((body) => String(body.text).split('\n')[0]),
    async play() {
      for (const next of steps) {
        step = next
        now += minutesPerTick * 60_000
        await tick()
      }
    },
  }
}

let now = 0
beforeEach(() => {
  now = 1_800_000_000_000
  vi.spyOn(Date, 'now').mockImplementation(() => now)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('monitor', () => {
  it('alerts a sponsor one lamport under its floor once, and resolves it with how long it lasted, threaded under the Telegram message', async () => {
    let id = 40
    const telegram = () => Response.json({ ok: true, result: { message_id: ++id } })
    const { posted, play } = run(
      [
        { sponsor: SOL / 2n, hook: telegram },
        { sponsor: SOL / 2n - 1n, hook: telegram },
        { sponsor: 0n, hook: telegram },
        { sponsor: SOL, hook: telegram },
        { sponsor: SOL, hook: telegram },
      ],
      CONFIG,
      47,
    )
    await play()
    const alert = `🔴 shhh · Pool sponsor low on SOL\n${SPONSOR}: 0.500 SOL, below 0.500 SOL. Top it up`
    const resolved = '✅ shhh · Resolved: Pool sponsor low on SOL\nLasted 2 h 21 min'
    expect(posted).toEqual([
      { text: alert, content: alert, link_preview_options: { is_disabled: true } },
      {
        text: resolved,
        content: resolved,
        link_preview_options: { is_disabled: true },
        reply_parameters: { message_id: 41, allow_sending_without_reply: true },
      },
    ])
  })

  it('keeps a low balance open until it is back to 1.2 times the floor for two checks', async () => {
    const { posted, play } = run([
      { sponsor: (SOL * 4n) / 10n },
      { sponsor: (SOL * 55n) / 100n },
      { sponsor: (SOL * 6n) / 10n - 1n },
      { sponsor: (SOL * 6n) / 10n },
      { sponsor: (SOL * 6n) / 10n },
    ])
    await play()
    expect(posted.map((body) => body.text)).toEqual([
      `🔴 shhh · Pool sponsor low on SOL\n${SPONSOR}: 0.400 SOL, below 0.500 SOL. Top it up`,
      '✅ shhh · Resolved: Pool sponsor low on SOL\nLasted 4 min',
    ])
  })

  it('keys balances by role, so one address in two roles alerts for each', async () => {
    const watched = [
      { role: 'Pool sponsor', account: SPONSOR, lowLamports: SOL / 2n },
      { role: 'Predictions sponsor', account: SPONSOR, lowLamports: SOL / 10n },
    ]
    const { texts, play } = run([{ sponsor: SOL / 4n }, { sponsor: SOL / 20n }], { ...CONFIG, watched })
    await play()
    expect(texts()).toEqual(['🔴 shhh · Pool sponsor low on SOL', '🔴 shhh · Predictions sponsor low on SOL'])
  })

  it('retries an alert and its resolution until the webhook takes them, and posts each once', async () => {
    const down = () => new Response('', { status: 502 })
    const { texts, logs, play } = run([{ sponsor: 0n, hook: down }, { sponsor: 0n }, {}, { hook: down }, {}, {}])
    await play()
    expect(texts()).toEqual([
      '🔴 shhh · Pool sponsor low on SOL',
      '🔴 shhh · Pool sponsor low on SOL',
      '✅ shhh · Resolved: Pool sponsor low on SOL',
      '✅ shhh · Resolved: Pool sponsor low on SOL',
    ])
    expect(logs.filter(([event]) => event === 'alert-webhook-failed')).toEqual([
      ['alert-webhook-failed', { error: 'Error: HTTP 502' }],
      ['alert-webhook-failed', { error: 'Error: HTTP 502' }],
    ])
  })

  it('never resolves an alert that cleared before any post of it got through', async () => {
    const { texts, play } = run([{ sponsor: 0n, hook: () => new Response('', { status: 500 }) }, {}, {}, {}])
    await play()
    expect(texts()).toEqual(['🔴 shhh · Pool sponsor low on SOL'])
  })

  it('holds open alerts through failed reads, and after two failed checks also raises one RPC alert listing them', async () => {
    const down = new Error('429 Too Many Requests')
    const { posted, logs, play } = run([
      { sponsor: 0n, pool: pool({ paused: true }) },
      { sponsor: down, pool: down },
      { sponsor: down, pool: down },
      {},
      {},
    ])
    await play()
    expect(posted.map((body) => body.text)).toEqual([
      expect.stringContaining('🔴 shhh · Pool sponsor low on SOL\n'),
      expect.stringContaining('🔴 shhh · Pool paused\n'),
      "🔴 shhh · Can't read from the RPC\nPool sponsor balance: Error: 429 Too Many Requests\nthe pool: Error: 429 Too Many Requests",
      '✅ shhh · Resolved: Pool sponsor low on SOL\nLasted 4 min',
      '✅ shhh · Resolved: Pool paused\nLasted 4 min',
      "✅ shhh · Resolved: Can't read from the RPC\nLasted 2 min",
    ])
    expect(logs).toContainEqual(['monitor-read-failed', { what: 'the pool', error: 'Error: 429 Too Many Requests' }])
  })

  it('raises one RPC alert for different reads failing in a row, and keeps it through a flap until two good checks', async () => {
    const down = new Error('fetch failed')
    const { posted, play } = run([{ sponsor: down }, {}, {}, { pool: down }, { sponsor: down }, {}, { pool: down }, {}, {}])
    await play()
    expect(posted.map((body) => body.text)).toEqual([
      "🔴 shhh · Can't read from the RPC\nPool sponsor balance: Error: fetch failed",
      "✅ shhh · Resolved: Can't read from the RPC\nLasted 4 min",
    ])
  })

  it('keeps open alerts across restarts: no second post, two good checks to resolve, and the resolution still threads under the first', async () => {
    const stateFile = join(mkdtempSync(join(tmpdir(), 'shhh-monitor-')), 'open.json')
    const telegram = () => Response.json({ ok: true, result: { message_id: 7 } })
    const config = { ...CONFIG, stateFile }
    const before = run([{ sponsor: 0n, hook: telegram }], config)
    await before.play()
    const restarted = run([{ sponsor: 0n }], config)
    await restarted.play()
    const after = run([{}, {}], config)
    await after.play()
    expect(before.texts()).toEqual(['🔴 shhh · Pool sponsor low on SOL'])
    expect(restarted.posted).toEqual([])
    expect(after.posted).toEqual([
      expect.objectContaining({
        text: '✅ shhh · Resolved: Pool sponsor low on SOL\nLasted 3 min',
        reply_parameters: { message_id: 7, allow_sending_without_reply: true },
      }),
    ])
    const again = run([{}, {}], config)
    await again.play()
    expect(again.posted).toEqual([])
  })

  it.each([
    ['not JSON', '{"balance'],
    ['an array', '[{"title": "x", "at": 0}]'],
    ['an entry without a title', '{"paused": {"at": 0}}'],
  ])('starts empty and says so from a state file that is %s', async (_, content) => {
    const stateFile = join(mkdtempSync(join(tmpdir(), 'shhh-monitor-')), 'open.json')
    writeFileSync(stateFile, content)
    const { texts, logs, play } = run([{ sponsor: 0n }, {}, {}], { ...CONFIG, stateFile })
    await play()
    expect(logs[0]).toEqual(['monitor-state-unreadable', { error: expect.any(String) }])
    expect(texts()).toEqual(['🔴 shhh · Pool sponsor low on SOL', '✅ shhh · Resolved: Pool sponsor low on SOL'])
  })

  it('starts quietly without a state file, and never replies to a saved message id that is not a number', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shhh-monitor-'))
    const missing = run([{}], { ...CONFIG, stateFile: join(dir, 'missing.json') })
    await missing.play()
    expect(missing.logs).toEqual([])
    const stateFile = join(dir, 'open.json')
    writeFileSync(stateFile, JSON.stringify({ paused: { title: 'Pool paused', at: 0, messageId: '41' } }))
    const { posted, play } = run([{}, {}], { ...CONFIG, stateFile })
    await play()
    expect(posted).toEqual([expect.not.objectContaining({ reply_parameters: expect.anything() })])
  })

  it('alerts negative insurance instead of the pause it causes, then the pause until the admin unpauses', async () => {
    const { posted, texts, play } = run([
      { pool: pool({ insurance: -1_250_000n, paused: true }) },
      { pool: pool({ insurance: 0n, paused: true }) },
      { pool: pool() },
      { pool: pool() },
    ])
    await play()
    expect(posted[0]?.text).toBe(
      '🔴 shhh · Pool insurance below zero\nInsurance -1.25 USDC: orders and deposits are paused. Run pnpm admin fund-insurance, then pnpm admin unpause',
    )
    expect(texts()).toEqual([
      '🔴 shhh · Pool insurance below zero',
      '🔴 shhh · Pool paused',
      '✅ shhh · Resolved: Pool insurance below zero',
      '✅ shhh · Resolved: Pool paused',
    ])
  })

  it('stays quiet through a deploy: single bad /health checks two good ones apart', async () => {
    const down = async () => new Response('', { status: 502 })
    const { posted, play } = run([{}, { health: down }, {}, {}, { health: down }, {}], { ...CONFIG, health: [{ name: 'API', url: HEALTH }] })
    await play()
    expect(posted).toEqual([])
  })

  it('alerts a flapping API once: two failures in three checks are enough', async () => {
    const down = async () => new Response('', { status: 502 })
    const { texts, play } = run([{ health: down }, {}, { health: down }, {}, { health: down }], { ...CONFIG, health: [{ name: 'API', url: HEALTH }] })
    await play()
    expect(texts()).toEqual(['🔴 shhh · API down'])
  })

  it.each([
    ['an error status', async () => new Response('', { status: 502 }), 'Error: HTTP 502'],
    ['a page that is not /health', async () => new Response('<!doctype html>'), 'SyntaxError'],
    ['JSON without ok: true', async () => Response.json({ status: 'up' }), 'Error: no ok: true in the body'],
    ['a refused connection', async () => Promise.reject(new TypeError('fetch failed')), 'TypeError: fetch failed'],
  ])('alerts the API down after two checks with %s, holds it through a flap, and resolves it after two good ones', async (_, down, error) => {
    const { posted, play } = run([{ health: down }, { health: down }, {}, { health: down }, {}, {}], { ...CONFIG, health: [{ name: 'API', url: HEALTH }] })
    await play()
    expect(posted.map((body) => body.text)).toEqual([
      expect.stringContaining(`🔴 shhh · API down\n${HEALTH}: ${error}`),
      '✅ shhh · Resolved: API down\nLasted 4 min',
    ])
  })

  it('gives up on a hanging /health after 5 s', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => AbortSignal.abort(new DOMException('timed out', 'TimeoutError')))
    const hang = (_: string, init?: RequestInit) =>
      new Promise<Response>((_, reject) => {
        if (init?.signal?.aborted) reject(init.signal.reason)
      })
    const { logs, play } = run([{}, {}], { ...CONFIG, webhookUrl: undefined, health: [{ name: 'API', url: HEALTH }] })
    vi.stubGlobal('fetch', vi.fn(hang))
    await play()
    expect(timeout).toHaveBeenCalledWith(5_000)
    expect(logs).toContainEqual(['alert', { key: 'health API', title: 'API down', text: `${HEALTH}: TimeoutError: timed out` }])
  })

  it('gives up on a hanging webhook after 5 s and posts the alert again on the next check', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => AbortSignal.abort(new DOMException('timed out', 'TimeoutError')))
    const { posted, logs, play } = run([{ sponsor: 0n }, { sponsor: 0n }])
    const hang = vi.fn(
      (_: string, init?: RequestInit) =>
        new Promise<Response>((_, reject) => {
          if (init?.signal?.aborted) reject(init.signal.reason)
        }),
    )
    vi.stubGlobal('fetch', hang)
    await play()
    expect(timeout).toHaveBeenCalledWith(5_000)
    expect(hang).toHaveBeenCalledTimes(2)
    expect(posted).toEqual([])
    expect(logs.filter(([event]) => event === 'alert-webhook-failed')).toEqual([
      ['alert-webhook-failed', { error: 'TimeoutError: timed out' }],
      ['alert-webhook-failed', { error: 'TimeoutError: timed out' }],
    ])
  })

  it('only logs without a webhook, and refuses a webhook that is not a URL without printing it', async () => {
    const { logs, play } = run([{ sponsor: 0n }, {}, {}], { ...CONFIG, webhookUrl: undefined })
    await play()
    expect(fetch).not.toHaveBeenCalled()
    expect(logs.map(([event]) => event)).toEqual(['alert', 'alert-resolved'])
    expect(() => run([], { ...CONFIG, webhookUrl: 'api.telegram.org/botSECRET/sendMessage' })).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining('SECRET') }),
    )
  })
})
