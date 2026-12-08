import { isStale, margin, type PhoenixAccounts } from '@shhh/sdk'
import type { Address, Instruction } from '@solana/kit'
import { useEffect, useMemo, useRef, useState } from 'react'
import { phoenixAccounts, sendSponsored, type Snapshot, snapshotReader } from './chain.ts'
import { attempt, errorText } from './format.ts'
import { refreshEvery } from './plans.ts'

const POLL_MS = 3_000
const RETRY_MS = 5_000

export type Pool = ReturnType<typeof usePool>

export function depositRoom({ pool, user }: Pick<Snapshot, 'pool' | 'user'>): bigint {
  const yours = pool.userCap - (user && user.collateral > 0n ? user.collateral : 0n)
  const everyones = pool.poolCap - pool.totalCollateral
  const room = yours < everyones ? yours : everyones
  return room > 0n ? room : 0n
}

export function usePool(alias: Address | undefined) {
  const [phoenix, setPhoenix] = useState<PhoenixAccounts>()
  const [latestRead, setSnapshot] = useState<{ alias: Address | undefined; read: Snapshot }>()
  const [updatedAt, setUpdatedAt] = useState(0)
  const [pollError, setPollError] = useState<string>()
  const [blocked, setBlocked] = useState(false)
  const [status, setStatus] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [landed, setLanded] = useState(0n)
  const [held, setHeld] = useState(false)
  const moving = useRef(false)
  moving.current = landed > 0n
  const latest = useRef(0)

  useEffect(
    () =>
      phoenix
        ? undefined
        : refreshEvery(
            () =>
              phoenixAccounts().catch((error: unknown) => {
                setPollError(`Phoenix accounts unavailable: ${String(error)}`)
                throw error
              }),
            RETRY_MS,
            setPhoenix,
            () => setBlocked(true),
          ),
    [phoenix],
  )

  const snapshot = latestRead?.alias === alias ? latestRead?.read : undefined
  const read = useMemo(() => (phoenix ? snapshotReader(alias, phoenix) : undefined), [alias, phoenix])

  async function refresh() {
    if (!read) return
    const ticket = ++latest.current
    try {
      const next = await read()
      if (ticket !== latest.current) return
      setSnapshot({ alias, read: next })
      setUpdatedAt(Date.now())
      setPollError(undefined)
    } catch (error) {
      if (ticket === latest.current) setPollError(errorText(error))
    }
  }

  useEffect(() => {
    if (!read) return
    let live = true
    let timer: ReturnType<typeof setTimeout>
    const loop = async () => {
      if (!document.hidden || moving.current) await refresh()
      if (live) timer = setTimeout(loop, POLL_MS)
    }
    void loop()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [read])

  async function act(label: string, build: () => Promise<Instruction[]>) {
    setBusy(true)
    setStatus(`${label}…`)
    try {
      const signature = await sendSponsored(await build())
      setStatus(`${label} confirmed: ${signature.slice(0, 16)}…`)
    } catch (error) {
      setStatus(`${label} failed: ${errorText(error)}`)
    } finally {
      await refresh()
      setBusy(false)
    }
  }

  // while a withdrawal gathers its money, nothing may move it back into the pool
  function hold(on: boolean) {
    setHeld(on)
    setLanded(0n)
  }

  const user = snapshot?.user ?? undefined
  const waitsForMark = Boolean(
    snapshot && user?.positions.some(({ marketIndex }) => {
      const data = snapshot.markets.get(marketIndex)
      return !data || isStale(data, snapshot.slot)
    }),
  )
  const health = snapshot && user && attempt(() => margin(user, snapshot.pool, snapshot.markets))
  return { live: snapshot && phoenix && { ...snapshot, phoenix }, reachable: phoenix !== undefined, health, waitsForMark, updatedAt, pollError, blocked, status, busy, act, landed, noteLanded: (amount: bigint) => setLanded((now) => now + amount), clearLanded: () => setLanded(0n), held, hold }
}
