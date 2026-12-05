import { type Chunk, chunkBits, type Deposit, grossFor, planFunding, planSweep, type PrivacyLevel, type RailTerms } from '@nameless/core'
import { type Journal, MAGICBLOCK_LEVELS, type Op, planMagicBlock, RailError, type RailId, type RailSession, type RailToken } from '@nameless/rails'
import { ata, USDC_MINT } from '@nameless/sdk'
import type { Address } from '@solana/kit'
import { type Connection, PublicKey } from '@solana/web3.js'
import { useEffect, useRef, useState } from 'react'
import { tokenAmount } from './chain.ts'
import { SERVER_URL } from './config.ts'
import { sol, usd } from './format.ts'
import { arrivalCheck, byPlan, depositShortfall, expectedLeft, foldedInto, nextStep, ownerHash, railOf, recordedRail } from './plans.ts'
import { RAILS } from './rails.ts'

const RETRY_MS = 30_000

export const LEVELS: { level: PrivacyLevel; label: string; spacing: string }[] = [
  { level: 'fast', label: 'Fast', spacing: 'one withdrawal 1–3 minutes after the deposit, keep this tab open' },
  { level: 'balanced', label: 'Balanced', spacing: '3 withdrawals a few minutes apart, keep this tab open' },
  { level: 'max', label: 'Max', spacing: '5 withdrawals over a few hours, keep this tab open' },
]

const span = (ms: number) => (ms < 7_200_000 ? `${ms / 60_000} minutes` : `${ms / 3_600_000} hours`)

export function spacing(rail: RailId, level: PrivacyLevel): string | undefined {
  if (rail !== 'magicblock') return LEVELS.find((option) => option.level === level)?.spacing
  const { split, minDelayMs, maxDelayMs } = MAGICBLOCK_LEVELS[level]
  return `${split} equal parts at random times ${span(minDelayMs)} to ${span(maxDelayMs)} after the deposit lands, paid by MagicBlock whether this tab is open or not`
}

export function planChunks(rail: RailId, deposit: bigint, level: PrivacyLevel, terms: RailTerms): Chunk[] {
  return rail === 'magicblock' ? planMagicBlock(deposit, level) : planFunding(deposit, level, terms)
}

export type Plan = { id: string; rail: RailId; deposit: bigint; chunks: Chunk[]; terms: RailTerms; bits?: number[] | undefined }

type PlanRail = {
  token: RailToken
  owner: { address: Address; rpc: Connection }
  recipient: Connection
  to: Address | undefined
  open(plan: string, rail: RailId): Promise<RailSession>
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
export const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

async function crowd(rail: RailId): Promise<{ windowMs: number; deposits: Deposit[] }> {
  const response = await fetch(`${SERVER_URL}/crowd?rail=${rail}`)
  if (response.status === 503) throw new Error('crowd data still loading on the server, try again in a few minutes')
  if (!response.ok) throw new Error(`crowd data unavailable (${response.status})`)
  const body = (await response.json()) as { windowMs: number; deposits: [string, number][] }
  return { windowMs: body.windowMs, deposits: body.deposits.map(([amount, at]) => ({ amount: BigInt(amount), at })) }
}

async function score(rail: RailId, deposit: bigint, chunks: Chunk[], terms: RailTerms): Promise<number[]> {
  const { windowMs, deposits } = await crowd(rail)
  const now = Date.now()
  return chunks.map((chunk) =>
    chunkBits(
      { gross: grossFor(chunk.amount, terms.fee), arrivesAt: now + chunk.atMs, depositAt: now, ownDeposit: deposit, sameToken: true, windowMs, fee: terms.fee },
      deposits,
    ),
  )
}

export async function walletBalances(rpc: Connection, wallet: Address): Promise<{ lamports: bigint; usdc: bigint }> {
  const [account, usdc] = await rpc.getMultipleAccountsInfo([new PublicKey(wallet), new PublicKey(await ata(wallet, USDC_MINT))])
  return { lamports: BigInt(account?.lamports ?? 0), usdc: usdc ? tokenAmount(usdc.data) : 0n }
}

export function usePlans(journalReady: Promise<Journal>, rail: PlanRail) {
  const [draft, setDraft] = useState<Plan>()
  const [ready, setReady] = useState(false)
  const [ops, setOps] = useState<Op[]>([])
  const [status, setStatus] = useState<string>()
  const [busy, setBusy] = useState(false)
  const sessions = useRef(new Map<string, RailSession & { rail: RailId }>())
  const mounted = useRef(true)
  const format = rail.token === 'SOL' ? sol : usd

  useEffect(() => {
    mounted.current = true
    journalReady.then(
      async (journal) => {
        setOps(await journal.resume())
        setReady(true)
      },
      (error: unknown) => setStatus(`This is off in this tab (${message(error)}). Close the other tab and reload.`),
    )
    return () => {
      mounted.current = false
    }
  }, [journalReady])

  const plans = [...byPlan(ops)].map(([id, planOps]) => ({ id, ops: planOps, rail: railOf(planOps), next: nextStep(planOps, Date.now()) }))
  const idle = plans.every((plan) => plan.next.kind === 'finished')

  async function step(label: string, work: () => Promise<void>) {
    setBusy(true)
    setStatus(`${label}…`)
    try {
      await work()
      setStatus(undefined)
    } catch (error) {
      setStatus(`${label} stopped: ${message(error)}`)
    } finally {
      setOps(await (await journalReady).resume())
      setBusy(false)
    }
  }

  function destination(): Address {
    if (!rail.to) throw new Error('name where the withdrawals go first')
    return rail.to
  }

  async function sessionFor(plan: string) {
    const open = sessions.current.get(plan)
    if (open) return open
    const railId = recordedRail(byPlan(ops).get(plan) ?? [], await ownerHash(plan, rail.owner.address))
    const session = Object.assign(await rail.open(plan, railId), { rail: railId })
    sessions.current.set(plan, session)
    return session
  }

  async function assertFunded(deposit: bigint, railId: RailId) {
    const shortfall = depositShortfall(deposit, rail.token, railId, await walletBalances(rail.owner.rpc, rail.owner.address))
    if (shortfall) throw new Error(shortfall)
  }

  async function preview(railId: RailId, deposit: bigint, chunksFor: (terms: RailTerms) => Chunk[], scored: boolean) {
    const id = crypto.randomUUID()
    const session = Object.assign(await rail.open(id, railId), { rail: railId })
    sessions.current.set(id, session)
    const terms = await session.terms()
    const chunks = chunksFor(terms)
    const sent = session.arrived ? chunks.reduce((sum, chunk) => sum + grossFor(chunk.amount, terms.fee), 0n) : deposit
    setDraft({ id, rail: railId, deposit: sent, chunks, terms, bits: scored ? await score(railId, sent, chunks, terms) : undefined })
  }

  async function start(plan: Plan) {
    destination()
    await assertFunded(plan.deposit, plan.rail)
    const journal = await journalReady
    await journal.remove((await foldedInto(plan.rail, await journal.resume(), rail.owner.address)).map((op) => op.id))
    await journal.add([
      {
        id: `${plan.id}:deposit`,
        atMs: 0,
        action: { kind: 'deposit', amount: plan.deposit, plan: plan.id, rail: plan.rail, ownerHash: await ownerHash(plan.id, rail.owner.address) },
        state: 'planned',
      },
      ...plan.chunks.map((chunk, i) => ({
        id: `${plan.id}:withdraw-${i}`,
        atMs: chunk.atMs,
        action: { kind: 'withdraw' as const, amount: chunk.amount },
        state: 'planned' as const,
      })),
    ])
    setDraft(undefined)
    await depositAndRun(plan.id, plan.deposit, plan.chunks)
  }

  async function depositAgain(plan: string, amount: bigint) {
    const { rail: railId } = await sessionFor(plan)
    destination()
    await assertFunded(amount, railId)
    const chunks = (byPlan(ops).get(plan) ?? []).flatMap((op) => (op.action.kind === 'withdraw' ? [{ amount: op.action.amount, atMs: op.atMs }] : []))
    await depositAndRun(plan, amount, chunks)
  }

  async function depositAndRun(plan: string, amount: bigint, chunks: readonly Chunk[]) {
    const session = await sessionFor(plan)
    const route = { to: destination(), chunks }
    await (await journalReady).run(`${plan}:deposit`, { railBalance: 0n, delta: amount }, (onSigned) => session.deposit(amount, onSigned, route))
    await withdrawals(plan)
  }

  async function withdrawals(plan: string) {
    const to = destination()
    const journal = await journalReady
    const session = await sessionFor(plan)
    const { fee } = await session.terms()
    const name = RAILS[session.rail].name
    while (mounted.current) {
      const current = await journal.resume()
      setOps(current)
      const planOps = byPlan(current).get(plan) ?? []
      const next = nextStep(planOps, Date.now())
      if (next.kind !== 'withdraw') return
      if (next.waitMs > 0) {
        const minutes = Math.ceil(next.waitMs / 60_000)
        setStatus(
          session.arrived
            ? `${name} pays out by itself within ${minutes} min; this tab only checks that it arrived. You can close it and come back.`
            : `Next withdrawal in ${minutes} min. Keep this tab open.`,
        )
        await sleep(Math.min(next.waitMs, RETRY_MS))
        continue
      }
      const gross = grossFor(next.op.action.amount, fee)
      if (session.arrived) {
        const deposit = planOps.find((op) => op.action.kind === 'deposit')?.claim?.signed?.signature
        if (!deposit) throw new Error('the deposit has no recorded signature to check arrivals against')
        const expected = next.op.action.amount
        const arrived = await session.arrived(to, deposit)
        const check = arrivalCheck(expected, arrived.amount, next.waitMs)
        if (check === 'waiting') {
          setStatus(`${name} has paid ${format(arrived.amount)} of ${format(expected)} so far. Checking again shortly.`)
          await sleep(RETRY_MS)
          continue
        }
        await journal.run(next.op.id, { railBalance: 0n, delta: -gross }, async () => {
          if (check === 'overdue') throw new RailError('refused', `${name} paid ${format(arrived.amount)} of ${format(expected)} by a day after its window ended`)
          return arrived.tx
        })
        continue
      }
      const balance = await session.balance()
      if (balance < gross) {
        setStatus(`Waiting for ${RAILS[session.rail].name} to show the funds for the next withdrawal. Keep this tab open.`)
        await sleep(RETRY_MS)
        continue
      }
      await journal.run(next.op.id, { railBalance: balance, delta: -gross }, () => session.withdrawTo(to, next.op.action.amount))
    }
  }

  async function settle(plan: string, planOps: Op[]) {
    const journal = await journalReady
    for (const op of planOps.filter((candidate) => candidate.state === 'unknown')) {
      if (op.action.kind === 'deposit') await journal.settle(op.id, { owner: rail.owner.rpc })
      else await journal.settle(op.id, { railBalance: await (await sessionFor(plan)).balance(), recipient: rail.recipient })
    }
  }

  async function sweep(plan: string, planOps: Op[]) {
    const session = await sessionFor(plan)
    const balance = await session.balance()
    const journal = await journalReady
    if (balance === 0n && (session.arrived || expectedLeft(planOps) <= 0n)) return journal.remove(planOps.map((op) => op.id))
    if (balance === 0n) throw new Error(`${RAILS[session.rail].name} shows nothing under this plan but it should hold ${format(expectedLeft(planOps))}: keeping the plan, try again later`)
    destination()
    const chunk = planSweep(balance, await session.terms(), Math.max(...planOps.map((op) => op.atMs)))
    if (!chunk) throw new Error(`${format(balance)} is left under this plan, too little to withdraw after the rail fee`)
    await journal.add([
      { id: `${plan}:withdraw-${planOps.length - 1}`, atMs: chunk.atMs, action: { kind: 'withdraw', amount: chunk.amount }, state: 'planned' },
    ])
    await withdrawals(plan)
  }

  async function discard(planOps: Op[]) {
    await (await journalReady).remove(planOps.map((op) => op.id))
  }

  return {
    ready,
    plans,
    idle,
    draft,
    status,
    busy,
    format,
    clearDraft: () => setDraft(undefined),
    preview: (railId: RailId, deposit: bigint, chunksFor: (terms: RailTerms) => Chunk[], scored = true) =>
      step('Preparing', () => preview(railId, deposit, chunksFor, scored)),
    start: (plan: Plan) => step('Starting', () => start(plan)),
    depositAgain: (plan: string, amount: bigint) => step('Depositing', () => depositAgain(plan, amount)),
    resume: (plan: string) => step('Continuing', () => withdrawals(plan)),
    settle: (plan: string, planOps: Op[]) => step('Checking', () => settle(plan, planOps)),
    sweep: (plan: string, planOps: Op[]) => step('Withdrawing what is left', () => sweep(plan, planOps)),
    discard: (planOps: Op[]) => step('Discarding', () => discard(planOps)),
  }
}
