import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { decodePool } from '@shhh/sdk'
import type { Address } from '@solana/kit'

const HTTP_TIMEOUT_MS = 5_000
const isBrief = (key: string) => key.startsWith('health') || key === 'read rpc'
const RECOVERED_PERCENT = 120n

type Alert = { key: string; title: string; text: string }
type Log = (event: string, data: Record<string, unknown>) => void
type Opened = { title: string; at: number; messageId: number | undefined }

export type Reads = { balance(account: Address): Promise<bigint>; pool(): Promise<Uint8Array> }
export type MonitorConfig = {
  webhookUrl: string | undefined
  health: readonly { name: string; url: string }[]
  stateFile: string | undefined
  watched: { role: string; account: Address; lowLamports: bigint }[]
}

const errorText = (error: unknown) => (error instanceof Error ? `${error.name}: ${error.message}` : String(error))
const sol = (lamports: bigint) => `${(Number(lamports) / 1e9).toFixed(3)} SOL`

function loadOpen(file: string | undefined, log: Log): [string, Opened][] {
  if (!file) return []
  try {
    const saved: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (typeof saved !== 'object' || saved === null || Array.isArray(saved)) throw new Error('not an object')
    return Object.entries(saved as Record<string, Partial<Opened> | null>).map(([key, opened]) => {
      if (typeof opened?.title !== 'string' || typeof opened.at !== 'number') throw new Error(`bad entry ${key}`)
      return [key, { title: opened.title, at: opened.at, messageId: typeof opened.messageId === 'number' ? opened.messageId : undefined }]
    })
  } catch (error) {
    if ((error as { code?: unknown }).code !== 'ENOENT') log('monitor-state-unreadable', { error: errorText(error) })
    return []
  }
}

export function monitor(reads: Reads, config: MonitorConfig, log: Log) {
  if (config.webhookUrl !== undefined && !URL.canParse(config.webhookUrl)) throw new Error('ALERT_WEBHOOK_URL is not a URL')
  const open = new Map<string, Opened>(loadOpen(config.stateFile, log))
  let seen = new Set<string>(open.keys())
  let earlier = new Set<string>()
  let failedReads: string[] = []
  const unreadable = (what: string, error: unknown, ...keys: string[]): Alert[] => {
    log('monitor-read-failed', { what, error: errorText(error) })
    failedReads.push(`${what}: ${errorText(error)}`)
    return keys.filter((key) => open.has(key)).map((key) => ({ key, title: '', text: '' }))
  }
  const save = () => {
    if (!config.stateFile) return
    try {
      writeFileSync(`${config.stateFile}.tmp`, JSON.stringify(Object.fromEntries(open)))
      renameSync(`${config.stateFile}.tmp`, config.stateFile)
    } catch (error) {
      log('monitor-state-failed', { error: errorText(error) })
    }
  }

  async function balanceAlerts(): Promise<Alert[]> {
    const alerts = await Promise.all(
      config.watched.map(async ({ role, account, lowLamports }) => {
        const key = `balance ${role}`
        try {
          const lamports = await reads.balance(account)
          if (lamports >= (open.has(key) ? (lowLamports * RECOVERED_PERCENT) / 100n : lowLamports)) return []
          return [{ key, title: `${role} low on SOL`, text: `${account}: ${sol(lamports)}, below ${sol(lowLamports)}. Top it up` }]
        } catch (error) {
          return unreadable(`${role} balance`, error, key)
        }
      }),
    )
    return alerts.flat()
  }

  async function poolAlerts(): Promise<Alert[]> {
    try {
      const { insurance, paused } = decodePool(await reads.pool())
      if (insurance < 0n) {
        const usdc = (Number(insurance) / 1e6).toFixed(2)
        const text = `Insurance ${usdc} USDC: orders and deposits are paused. Run pnpm admin fund-insurance, then pnpm admin unpause`
        return [{ key: 'insurance', title: 'Pool insurance below zero', text }]
      }
      return paused ? [{ key: 'paused', title: 'Pool paused', text: 'Orders and deposits are refused until pnpm admin unpause' }] : []
    } catch (error) {
      return unreadable('the pool', error, 'insurance', 'paused')
    }
  }

  async function healthAlerts({ name, url }: { name: string; url: string }): Promise<Alert[]> {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) })
      if (!res.ok) throw new Error(`HTTP ${res.status} ${(await res.text()).slice(0, 200)}`.trim())
      if (((await res.json()) as { ok?: unknown } | null)?.ok !== true) throw new Error('no ok: true in the body')
      return []
    } catch (error) {
      return [{ key: name === 'API' ? 'health' : `health ${name}`, title: `${name} down`, text: `${url}: ${errorText(error)}` }]
    }
  }

  async function notify(text: string, replyTo?: number): Promise<{ messageId: number | undefined } | undefined> {
    if (!config.webhookUrl) return { messageId: undefined }
    const reply = replyTo === undefined ? {} : { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } }
    try {
      const res = await fetch(config.webhookUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text, content: text, link_preview_options: { is_disabled: true }, ...reply }),
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const sent = (await res.json().catch(() => null)) as { result?: { message_id?: unknown } } | null
      const messageId = sent?.result?.message_id
      return { messageId: typeof messageId === 'number' ? messageId : undefined }
    } catch (error) {
      log('alert-webhook-failed', { error: errorText(error) })
      return undefined
    }
  }

  return async function tick() {
    failedReads = []
    const checks = [balanceAlerts(), poolAlerts(), ...config.health.map(healthAlerts)]
    const alerts = (await Promise.all(checks)).flat()
    if (failedReads.length > 0) alerts.push({ key: 'read rpc', title: "Can't read from the RPC", text: failedReads.join('\n') })
    const previous = seen
    const beforeThat = earlier
    earlier = previous
    seen = new Set(alerts.map((alert) => alert.key))
    const fresh = alerts.filter((alert) => !open.has(alert.key) && (!isBrief(alert.key) || previous.has(alert.key) || beforeThat.has(alert.key)))
    for (const alert of fresh) {
      log('alert', alert)
      const sent = await notify(`🔴 shhh · ${alert.title}\n${alert.text}`)
      if (!sent) continue
      open.set(alert.key, { title: alert.title, at: Date.now(), messageId: sent.messageId })
      save()
    }
    for (const [key, opened] of open) {
      if (seen.has(key) || previous.has(key)) continue
      const lasted = duration(Date.now() - opened.at)
      log('alert-resolved', { key, title: opened.title, lasted })
      if (!(await notify(`✅ shhh · Resolved: ${opened.title}\nLasted ${lasted}`, opened.messageId))) continue
      open.delete(key)
      save()
    }
  }
}

function duration(ms: number): string {
  const min = Math.round(ms / 60_000)
  if (min < 60) return `${min} min`
  const h = Math.floor(min / 60)
  return h < 24 ? `${h} h ${min % 60} min` : `${Math.floor(h / 24)} d ${h % 24} h`
}
