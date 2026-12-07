import { type Chunk, chunkBits, type Deposit, grossFor, planSweep, type RailTerms } from '@shhh/core'
import type { Journal, Op, RailId, RailSession, RailToken } from '@shhh/rails'
import { ata, USDC_MINT } from '@shhh/sdk'
import type { Address } from '@solana/kit'
import { type Connection, PublicKey } from '@solana/web3.js'
import { useEffect, useRef, useState } from 'react'
import { tokenAmount } from './chain.ts'
import { SERVER_URL } from './config.ts'
import { errorText, sol, usd } from './format.ts'
import { byPlan, depositShortfall, expectedLeft, foldedInto, nextStep, ownerHash, railOf, recordedRail } from './plans.ts'
import { RAILS } from './rails.ts'
import { runWithdrawals } from './withdrawals.ts'

export type Plan = { id: string; rail: RailId; deposit: bigint; chunks: Chunk[]; terms: RailTerms; bits?: number[] | undefined; sharedRpc?: string | undefined }

type PlanRail = {
  token: RailToken
  owner: { address: Address; rpc: Connection }
  recipient: Connection
  sharedRpc: string | undefined
  to: Address | undefined
  open(plan: string, rail: RailId): Promise<RailSession>
}

async function crowd(rail: RailId): Promise<{ windowMs: number; deposits: Deposit[] }> {
  const response = await fetch(`${SERVER_URL}/crowd?rail=${rail}`)
  if (response.status === 503) throw new Error('crowd data still loading on the server, try again in a few minutes')
  if (!response.ok) throw new Error(`crowd data unavailable (${response.status})`)
  const body = (await response.json()) as { windowMs: number; deposits: [string, number][] }
  return { windowMs: body.windowMs, deposits: body.deposits.map(([amount, at]) => ({ amount: BigInt(amount), at })) }
}

export async function draftPlan(
  id: string,
  railId: RailId,
  session: Pick<RailSession, 'terms' | 'arrived'>,
  deposit: bigint,
  chunksFor: (terms: RailTerms) => Chunk[],
  scored: boolean,
  sharedRpc: string | undefined,
): Promise<Plan> {
  const terms = await session.terms()
  const chunks = chunksFor(terms)
  const sent = session.arrived ? chunks.reduce((sum, chunk) => sum + grossFor(chunk.amount, terms.fee), 0n) : deposit
  const bits = scored ? await score(railId, sent, chunks, terms, Boolean(sharedRpc)) : undefined
  return { id, rail: railId, deposit: sent, chunks, terms, bits, sharedRpc }
}

async function score(rail: RailId, deposit: bigint, chunks: Chunk[], terms: RailTerms, sharedProvider: boolean): Promise<number[]> {
  const { windowMs, deposits } = await crowd(rail)
  const now = Date.now()
  return chunks.map((chunk) =>
    chunkBits(
      { gross: grossFor(chunk.amount, terms.fee), arrivesAt: now + chunk.atMs, depositAt: now, ownDeposit: deposit, sameToken: true, sharedProvider, windowMs, fee: terms.fee },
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
      (error: unknown) => setStatus(`This is off in this tab (${errorText(error)}). Close the other tab and reload.`),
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
      setStatus(`${label} stopped: ${errorText(error)}`)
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
    setDraft(await draftPlan(id, railId, session, deposit, chunksFor, scored, rail.sharedRpc))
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
    const session = await sessionFor(plan)
    await runWithdrawals(plan, {
      journal: await journalReady,
      session,
      name: RAILS[session.rail].name,
      to,
      format,
      live: () => mounted.current,
      show: setStatus,
      showOps: setOps,
    })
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
    sharedRpc: rail.sharedRpc,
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
