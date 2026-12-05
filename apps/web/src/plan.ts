import { type Chunk, chunkBits, type Deposit, grossFor, type PrivacyLevel, type RailTerms } from '@nameless/core'
import { type Journal, type Op, openJournal, type RailSession } from '@nameless/rails'
import type { Address } from '@solana/kit'
import type { Connection } from '@solana/web3.js'
import { useEffect, useRef, useState } from 'react'
import { SERVER_URL } from './config.ts'

const DEPOSIT_OP = 'deposit'

export const LEVELS: { level: PrivacyLevel; label: string; spacing: string }[] = [
  { level: 'fast', label: 'Fast', spacing: 'one withdrawal right away' },
  { level: 'balanced', label: 'Balanced', spacing: '3 withdrawals a few minutes apart' },
  { level: 'max', label: 'Max', spacing: '5 withdrawals over a few hours, keep this tab open' },
]

export type Plan = { id: string; deposit: bigint; chunks: Chunk[]; terms: RailTerms; bits?: number[] | undefined }

async function crowd(): Promise<{ windowMs: number; deposits: Deposit[] }> {
  const response = await fetch(`${SERVER_URL}/crowd`)
  if (!response.ok) throw new Error(`crowd data unavailable (${response.status})`)
  const body = (await response.json()) as { windowMs: number; deposits: [string, number][] }
  if (body.deposits.length === 0) throw new Error('crowd data still loading on the server, try again in a few minutes')
  return { windowMs: body.windowMs, deposits: body.deposits.map(([amount, at]) => ({ amount: BigInt(amount), at })) }
}

async function score(deposit: bigint, chunks: Chunk[], terms: RailTerms): Promise<number[]> {
  const { windowMs, deposits } = await crowd()
  const now = Date.now()
  return chunks.map((chunk) =>
    chunkBits(
      { gross: grossFor(chunk.amount, terms.fee), arrivesAt: now + chunk.atMs, depositAt: now, ownDeposit: deposit, sameToken: true, windowMs, fee: terms.fee },
      deposits,
    ),
  )
}

export type PlanRail = {
  open(plan: string): Promise<RailSession>
  to: Address | undefined
  owner: Connection
  recipient: Connection
}

export function planStatus(ops: readonly Op[]) {
  const deposit = ops.find((op) => op.id === DEPOSIT_OP)
  const stalled = deposit?.state === 'failed' || deposit?.state === 'refused'
  const unknown = ops.some((op) => op.state === 'unknown')
  const refused = ops.some((op) => op.action.kind === 'withdraw' && op.state === 'refused')
  const pending = !stalled && ops.some((op) => op.action.kind === 'withdraw' && (op.state === 'planned' || op.state === 'failed'))
  return { stalled, unknown, refused, pending, finished: ops.length > 0 && !stalled && !pending && !unknown && !refused }
}

export function usePlan(journalName: string, rail: PlanRail) {
  const [plan, setPlan] = useState<Plan>()
  const [ops, setOps] = useState<Op[]>([])
  const [status, setStatus] = useState<string>()
  const [busy, setBusy] = useState(false)
  const journal = useRef<Journal>(undefined)
  const session = useRef<RailSession>(undefined)

  useEffect(() => {
    let closed = false
    openJournal(journalName).then(
      async (opened) => {
        if (closed) return opened.close()
        journal.current = opened
        setOps(await opened.resume())
      },
      (error: unknown) => setStatus(`This plan is open in another tab (${String(error)})`),
    )
    return () => {
      closed = true
      void journal.current?.close()
    }
  }, [journalName])

  const depositOp = ops.find((op) => op.id === DEPOSIT_OP)
  const planId = depositOp?.action.kind === 'deposit' ? depositOp.action.plan : plan?.id

  async function step(label: string, work: () => Promise<void>) {
    setBusy(true)
    setStatus(`${label}…`)
    try {
      await work()
      setStatus(undefined)
    } catch (error) {
      setStatus(`${label} stopped: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      if (journal.current) setOps(await journal.current.resume())
      setBusy(false)
    }
  }

  async function preview(deposit: bigint, chunksFor: (terms: RailTerms) => Chunk[], scored: boolean) {
    const id = crypto.randomUUID()
    session.current = await rail.open(id)
    const terms = await session.current.terms()
    const chunks = chunksFor(terms)
    setPlan({ id, deposit, chunks, terms, bits: scored ? await score(deposit, chunks, terms) : undefined })
  }

  async function start() {
    const opened = journal.current!
    await opened.add([
      { id: DEPOSIT_OP, atMs: 0, action: { kind: 'deposit', amount: plan!.deposit, plan: plan!.id }, state: 'planned' },
      ...plan!.chunks.map((chunk, i) => ({
        id: `withdraw-${i}`,
        atMs: chunk.atMs,
        action: { kind: 'withdraw' as const, amount: chunk.amount },
        state: 'planned' as const,
      })),
    ])
    await opened.run(DEPOSIT_OP, { railBalance: 0n, delta: plan!.deposit }, (onSigned) =>
      session.current!.deposit(plan!.deposit, onSigned),
    )
    await withdrawals()
  }

  async function withdrawals() {
    const to = rail.to
    if (!to) throw new Error('name where the withdrawals go first')
    const opened = journal.current!
    session.current ??= await rail.open(planId!)
    const current = session.current
    const { fee } = await current.terms()
    for (;;) {
      const listed = await opened.resume()
      setOps(listed)
      const landed = listed.find((op) => op.id === DEPOSIT_OP)?.doneAt
      const next = listed.find((op) => op.action.kind === 'withdraw' && (op.state === 'planned' || op.state === 'failed'))
      if (!landed || !next) return
      const wait = landed + next.atMs - Date.now()
      if (wait > 0) {
        setStatus(`Next withdrawal in ${Math.ceil(wait / 60_000)} min. Keep this tab open.`)
        await new Promise((resolve) => setTimeout(resolve, Math.min(wait, 30_000)))
        continue
      }
      await opened.run(next.id, { railBalance: await current.balance(), delta: -grossFor(next.action.amount, fee) }, () =>
        current.withdrawTo(to, next.action.amount),
      )
    }
  }

  async function settle() {
    const opened = journal.current!
    for (const op of ops.filter((candidate) => candidate.state === 'unknown')) {
      if (op.action.kind === 'deposit') await opened.settle(op.id, { owner: rail.owner })
      else {
        session.current ??= await rail.open(planId!)
        await opened.settle(op.id, { railBalance: await session.current.balance(), recipient: rail.recipient })
      }
    }
  }

  async function discard() {
    if (!planStatus(ops).stalled) throw new Error('only a plan whose deposit never went through can be discarded')
    await journal.current!.clear()
    session.current = undefined
    setPlan(undefined)
  }

  return {
    ...planStatus(ops),
    plan,
    clearPlan: () => setPlan(undefined),
    ops,
    status,
    busy,
    preview: (deposit: bigint, chunksFor: (terms: RailTerms) => Chunk[], scored = true) =>
      step('Preparing', () => preview(deposit, chunksFor, scored)),
    start: () => step('Starting', start),
    resume: () => step('Continuing', withdrawals),
    settle: () => step('Checking', settle),
    discard: () => step('Starting over', discard),
  }
}
