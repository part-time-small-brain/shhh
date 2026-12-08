import { planSweep, type PrivacyLevel, type RailTerms } from '@shhh/core'
import type { Op, RailId, RailToken } from '@shhh/rails'
import { type Address, getBase16Decoder } from '@solana/kit'
import { sol, usd } from './format.ts'

export type Step =
  | { kind: 'deposit'; discardable: boolean }
  | { kind: 'settle' }
  | { kind: 'withdraw'; op: Op; waitMs: number }
  | { kind: 'finished'; refused: Op[] }

const LAMPORTS_FOR_DEPOSIT: Record<RailId, bigint> = { 'privacy-cash': 2_000_000n, cloak: 4_000_000n, nimbus: 3_000_000n, magicblock: 5_500_000n }
const CREATES_USDC_ACCOUNT: Record<RailId, boolean> = { 'privacy-cash': true, cloak: false, nimbus: true, magicblock: true }
export const ONE_BALANCE_PER_WALLET: Record<RailId, boolean> = { 'privacy-cash': false, cloak: false, nimbus: true, magicblock: false }
export const PAYS_OUT_ITSELF: Record<RailId, boolean> = { 'privacy-cash': false, cloak: false, nimbus: false, magicblock: true }
export const FUND_LEVELS: Record<RailId, PrivacyLevel[]> = { 'privacy-cash': ['max', 'fast'], cloak: ['fast'], nimbus: ['max', 'fast'], magicblock: ['max', 'fast'] }
const ARRIVAL_GRACE_MS = 24 * 3_600_000
const EXIT_GAS_FLOOR = 5_000_000n

export function offeredRails(nimbusGatewayToken: string | undefined): RailId[] {
  return nimbusGatewayToken ? ['privacy-cash', 'cloak', 'nimbus', 'magicblock'] : ['privacy-cash', 'cloak', 'magicblock']
}

export function exitNeedsGas(lamports: bigint, rails: readonly (RailId | undefined)[]): boolean {
  return lamports < EXIT_GAS_FLOOR || rails.some((rail) => rail !== undefined && lamports < LAMPORTS_FOR_DEPOSIT[rail])
}

export function byPlan(ops: readonly Op[]): Map<string, Op[]> {
  const plans = new Map<string, Op[]>()
  for (const op of ops) {
    const plan = op.id.slice(0, op.id.indexOf(':'))
    plans.set(plan, [...(plans.get(plan) ?? []), op])
  }
  return plans
}

export function nextStep(plan: readonly Op[], now: number): Step {
  if (plan.some((op) => op.state === 'unknown' || op.state === 'submitting')) return { kind: 'settle' }
  const deposit = plan.find((op) => op.action.kind === 'deposit')
  const withdrawals = plan.filter((op) => op.action.kind === 'withdraw').sort((a, b) => a.atMs - b.atMs)
  if (deposit?.state !== 'done') return { kind: 'deposit', discardable: withdrawals.every((op) => !op.claim) }
  let previous = deposit
  for (const op of withdrawals) {
    if (op.state === 'planned' || op.state === 'failed') {
      const since = previous.doneAt ?? previous.claim?.at ?? now
      return { kind: 'withdraw', op, waitMs: since + op.atMs - previous.atMs - now }
    }
    previous = op
  }
  return { kind: 'finished', refused: withdrawals.filter((op) => op.state === 'refused') }
}

export function arrivalCheck(expected: bigint, arrived: bigint, waitMs: number): 'arrived' | 'waiting' | 'overdue' {
  if (arrived >= expected) return 'arrived'
  return waitMs > -ARRIVAL_GRACE_MS ? 'waiting' : 'overdue'
}

function depositOf(plan: readonly Op[]) {
  const action = plan.find((op) => op.action.kind === 'deposit')?.action
  return action?.kind === 'deposit' ? action : undefined
}

export function railOf(plan: readonly Op[]): RailId | undefined {
  return depositOf(plan)?.rail
}

export function recordedRail(plan: readonly Op[], ownerHash: string): RailId {
  const deposit = depositOf(plan)
  if (deposit?.ownerHash !== ownerHash) throw new Error('this plan was started from a different wallet: connect that wallet to continue it')
  return deposit.rail
}

export async function usdcAccountSetup(rail: RailId, aliasHasUsdcAccount: () => Promise<boolean>): Promise<'ready' | 'sponsor'> {
  return CREATES_USDC_ACCOUNT[rail] || (await aliasHasUsdcAccount()) ? 'ready' : 'sponsor'
}

export async function fundingRefusal(rail: RailId, aliasHasUsdcAccount: () => Promise<boolean>): Promise<string | undefined> {
  if ((await usdcAccountSetup(rail, aliasHasUsdcAccount)) === 'ready') return undefined
  return "Cloak does not create your private account's USDC account and your wallet must not: use Set up for Cloak first"
}

export type Checked = { wallet: Address; rail: RailId }

export function checkedFor(checked: Checked | undefined, rail: RailId): Address | undefined {
  return checked?.rail === rail ? checked.wallet : undefined
}

export function answerWithin<T>(lookup: Promise<T>, waitMs: number, who: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${who} did not answer within ${waitMs / 1000} s, try again`)), waitMs)
  })
  return Promise.race([lookup, timeout]).finally(() => clearTimeout(timer))
}

export class RegionBlocked extends Error {
  constructor() {
    super('not available in your region')
  }
}

export function refreshEvery<T>(load: () => Promise<T>, everyMs: number, show: (value: T | undefined) => void, onBlocked?: () => void): () => void {
  let live = true
  let timer: ReturnType<typeof setTimeout> | undefined
  const run = async () => {
    let blocked = false
    const value = await load().catch((error: unknown) => {
      blocked = error instanceof RegionBlocked
      return undefined
    })
    if (!live) return
    if (blocked) return onBlocked?.()
    show(value)
    timer = setTimeout(run, everyMs)
  }
  void run()
  return () => {
    live = false
    clearTimeout(timer)
  }
}

export function relayerCreatesAccount(picked: RailId, openPlans: readonly (RailId | undefined)[]): boolean {
  return [picked, ...openPlans].every((rail) => rail === undefined || CREATES_USDC_ACCOUNT[rail])
}

export async function foldedInto(rail: RailId, ops: readonly Op[], owner: string): Promise<Op[]> {
  if (!ONE_BALANCE_PER_WALLET[rail]) return []
  const folded: Op[] = []
  for (const [plan, planOps] of byPlan(ops)) {
    const deposit = depositOf(planOps)
    const finished = nextStep(planOps, Date.now()).kind === 'finished'
    if (finished && deposit?.rail === rail && deposit.ownerHash === (await ownerHash(plan, owner))) folded.push(...planOps)
  }
  return folded
}

export function expectedLeft(plan: readonly Op[]): bigint {
  return plan.reduce((left, op) => (op.state === 'done' && op.claim ? left + op.claim.delta : left), 0n)
}

export function stuckLeft(plan: readonly Op[], terms: RailTerms): bigint | undefined {
  const rail = railOf(plan)
  if (!rail || ONE_BALANCE_PER_WALLET[rail]) return undefined
  const left = expectedLeft(plan)
  return left > 0n && !planSweep(left, terms, 0) ? left : undefined
}

export async function ownerHash(plan: string, owner: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${plan}:${owner}`))
  return getBase16Decoder().decode(new Uint8Array(digest))
}

export function depositShortfall(deposit: bigint, token: RailToken, rail: RailId, wallet: { lamports: bigint; usdc: bigint }): string | undefined {
  if (token === 'USDC' && wallet.usdc < deposit) return `the depositing wallet holds ${usd(wallet.usdc)} USDC, less than the ${usd(deposit)} deposit`
  const lamports = LAMPORTS_FOR_DEPOSIT[rail] + (token === 'SOL' ? deposit : 0n)
  if (wallet.lamports < lamports) return `the depositing wallet needs at least ${sol(lamports)} for the deposit`
  return undefined
}
