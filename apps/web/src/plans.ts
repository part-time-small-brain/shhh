import type { Op, RailId, RailToken } from '@nameless/rails'
import { getBase16Decoder } from '@solana/kit'
import { sol, usd } from './format.ts'

export type Step =
  | { kind: 'deposit'; discardable: boolean }
  | { kind: 'settle' }
  | { kind: 'withdraw'; op: Op; waitMs: number }
  | { kind: 'finished'; refused: Op[] }

const LAMPORTS_FOR_DEPOSIT: Record<RailId, bigint> = { 'privacy-cash': 2_000_000n, cloak: 4_000_000n }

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

export function railOf(plan: readonly Op[]): RailId | undefined {
  const deposit = plan.find((op) => op.action.kind === 'deposit')
  return deposit?.action.kind === 'deposit' ? deposit.action.rail : undefined
}

export function expectedLeft(plan: readonly Op[]): bigint {
  return plan.reduce((left, op) => (op.state === 'done' && op.claim ? left + op.claim.delta : left), 0n)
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
