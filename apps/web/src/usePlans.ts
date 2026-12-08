import { type Chunk, grossFor, planSweep, type RailTerms } from '@shhh/core'
import { assertRecipient, type Journal, type Op, planHash, type RailId, type RailSession, type RailToken } from '@shhh/rails'
import { ata, USDC_MINT } from '@shhh/sdk'
import type { Address } from '@solana/kit'
import { type Connection, PublicKey } from '@solana/web3.js'
import { useEffect, useRef, useState } from 'react'
import { tokenAmount } from './chain.ts'
import { errorText, sol, usd } from './format.ts'
import { byPlan, depositShortfall, expectedLeft, foldedInto, nextStep, ownerHash, PAYS_OUT_ITSELF, railOf, recordedRail, stuckLeft } from './plans.ts'
import { assertStillQuoted, type Plan, quotedPlan, readQuote } from './quote.ts'
import { RAILS } from './rails.ts'
import { runWithdrawals } from './withdrawals.ts'

type PlanRail = {
  token: RailToken
  owner: { address: Address; rpc: Connection }
  recipient: Connection
  sharedRpc: string | undefined
  to: Address | undefined
  sweepExactly?: bigint
  open(plan: string, rail: RailId): Promise<RailSession>
  prepare?: ((deposit: bigint, rail: RailId, say: (status: string) => void) => Promise<void>) | undefined
  onPaid?: ((amount: bigint) => void) | undefined
  paysOutAll?: boolean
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

  const [railTerms, setRailTerms] = useState<Partial<Record<RailId, RailTerms>>>({})
  const plans = [...byPlan(ops)].map(([id, planOps]) => {
    const planRail = railOf(planOps)
    const next = nextStep(planOps, Date.now())
    const terms = planRail && railTerms[planRail]
    return { id, ops: planOps, rail: planRail, next, stuck: next.kind === 'finished' && terms ? stuckLeft(planOps, terms) : undefined }
  })
  const unpriced = rail.sweepExactly === undefined ? [...new Set(plans.flatMap((plan) => (plan.next.kind === 'finished' && plan.rail && !PAYS_OUT_ITSELF[plan.rail] && !railTerms[plan.rail] ? [plan.rail] : [])))].join() : ''

  useEffect(() => {
    for (const id of unpriced ? (unpriced.split(',') as RailId[]) : []) {
      RAILS[id].terms(rail.owner.rpc, rail.token).then((terms) => setRailTerms((known) => ({ ...known, [id]: terms })), () => {})
    }
  }, [unpriced])
  const idle = plans.every((plan) => plan.next.kind === 'finished')
  const isPaying = (plan: (typeof plans)[number]) => plan.next.kind === 'withdraw' && (busy || Boolean(plan.rail && PAYS_OUT_ITSELF[plan.rail]))
  const needsTab = busy && plans.some((plan) => plan.next.kind === 'withdraw' && plan.rail && !PAYS_OUT_ITSELF[plan.rail])

  useEffect(() => {
    if (!needsTab) return
    const ask = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', ask)
    return () => window.removeEventListener('beforeunload', ask)
  }, [needsTab])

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

  async function destinationOf(plan: string): Promise<Address> {
    const to = destination()
    const planOps = byPlan(await (await journalReady).resume()).get(plan) ?? []
    // older plans recorded no recipient
    if (planOps.some(({ action }) => action.kind === 'deposit' && action.toHash)) await assertRecipient(planOps, to)
    return to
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
    const quote = await readQuote(railId, rail.recipient, rail.token, scored)
    setDraft(quotedPlan(quote, deposit, chunksFor(quote.terms), rail.sharedRpc))
  }

  async function start(plan: Plan) {
    destination()
    const terms = await RAILS[plan.rail].terms(rail.owner.rpc, rail.token)
    try {
      assertStillQuoted(plan, terms)
    } catch (error) {
      setDraft(undefined)
      throw error
    }
    await rail.prepare?.(plan.deposit, plan.rail, setStatus)
    await assertFunded(plan.deposit, plan.rail)
    const session = Object.assign(await rail.open(plan.id, plan.rail), { rail: plan.rail })
    sessions.current.set(plan.id, session)
    const journal = await journalReady
    await journal.remove((await foldedInto(plan.rail, await journal.resume(), rail.owner.address)).map((op) => op.id))
    await journal.add([
      {
        id: `${plan.id}:deposit`,
        atMs: 0,
        action: { kind: 'deposit', amount: plan.deposit, plan: plan.id, rail: plan.rail, ownerHash: await ownerHash(plan.id, rail.owner.address), toHash: await planHash(plan.id, destination()) },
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
    await destinationOf(plan)
    await rail.prepare?.(amount, railId, setStatus)
    await assertFunded(amount, railId)
    const chunks = (byPlan(ops).get(plan) ?? []).flatMap((op) => (op.action.kind === 'withdraw' ? [{ amount: op.action.amount, atMs: op.atMs }] : []))
    await depositAndRun(plan, amount, chunks)
  }

  async function depositAndRun(plan: string, amount: bigint, chunks: readonly Chunk[]) {
    const session = await sessionFor(plan)
    const route = { to: await destinationOf(plan), chunks }
    setStatus(`Sending it to ${RAILS[session.rail].name}. This can take a minute or two…`)
    await (await journalReady).run(`${plan}:deposit`, { railBalance: 0n, delta: amount }, (onSigned, firstTry) => session.deposit(amount, onSigned, route, firstTry))
    await withdrawals(plan)
  }

  async function withdrawals(plan: string) {
    const to = await destinationOf(plan)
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
      onPaid: rail.onPaid,
      paysOutAll: rail.paysOutAll,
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
    await destinationOf(plan)
    const terms = await session.terms()
    const after = Math.max(...planOps.map((op) => op.atMs))
    const exact = rail.sweepExactly !== undefined && grossFor(rail.sweepExactly, terms.fee) <= balance ? { amount: rail.sweepExactly, atMs: after } : undefined
    const chunk = rail.sweepExactly === undefined ? planSweep(balance, terms, after) : exact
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
    isPaying,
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
