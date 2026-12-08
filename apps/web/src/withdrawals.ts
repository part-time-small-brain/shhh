import { grossFor } from '@shhh/core'
import { type Journal, type Op, RailError, type RailSession, ReloadNeeded } from '@shhh/rails'
import type { Address } from '@solana/kit'
import { errorText } from './format.ts'
import { arrivalCheck, byPlan, expectedLeft, nextStep } from './plans.ts'

const RETRY_MS = 30_000
const FEE_WAIT_MS = 3_600_000

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

type Run = {
  journal: Journal
  session: RailSession
  name: string
  to: Address
  format: (amount: bigint) => string
  live: () => boolean
  show: (status: string) => void
  showOps: (ops: Op[]) => void
  onPaid?: ((amount: bigint) => void) | undefined
  paysOutAll?: boolean | undefined
}

export async function runWithdrawals(plan: string, { journal, session, name, to, format, live, show, showOps, onPaid, paysOutAll }: Run) {
  while (live()) {
    const current = await journal.resume()
    showOps(current)
    const planOps = byPlan(current).get(plan) ?? []
    const next = nextStep(planOps, Date.now())
    if (next.kind !== 'withdraw') return
    if (next.waitMs > 0) {
      const minutes = Math.ceil(next.waitMs / 60_000)
      show(
        session.arrived
          ? `${name} pays within ${minutes} min. You can close this tab.`
          : `Next withdrawal in ${minutes} min.`,
      )
      await sleep(Math.min(next.waitMs, RETRY_MS))
      continue
    }
    const read = async <T>(call: Promise<T>): Promise<{ value: T } | undefined> => {
      try {
        return { value: await call }
      } catch (error) {
        if (error instanceof ReloadNeeded) throw error
        show(`Couldn't reach ${name} (${errorText(error)}). Trying again.`)
        await sleep(RETRY_MS)
        return undefined
      }
    }
    const terms = await read(session.terms())
    if (!terms) continue
    const gross = grossFor(next.op.action.amount, terms.value.fee)
    if (session.arrived) {
      const deposit = planOps.find((op) => op.action.kind === 'deposit')?.claim?.signed?.signature
      if (!deposit) throw new Error('the deposit has no recorded signature to check arrivals against')
      const expected = next.op.action.amount
      const seen = await read(session.arrived(to, deposit))
      if (!seen) continue
      const arrived = seen.value
      const check = arrivalCheck(expected, arrived.amount, next.waitMs)
      if (check === 'waiting') {
        show(`${name} has paid ${format(arrived.amount)} of ${format(expected)} so far. Checking again shortly.`)
        await sleep(RETRY_MS)
        continue
      }
      await journal.run(next.op.id, { railBalance: 0n, delta: -gross }, async () => {
        if (check === 'overdue') throw new RailError('refused', `${name} paid ${format(arrived.amount)} of ${format(expected)} by a day after its window ended`)
        return arrived.tx
      })
      continue
    }
    const held = await read(session.balance())
    if (!held) continue
    const balance = held.value
    if (balance < gross) {
      const isLast = !planOps.some((op) => op.action.kind === 'withdraw' && op.id !== next.op.id && (op.state === 'planned' || op.state === 'failed'))
      const rest = balance - terms.value.fee(balance)
      if (paysOutAll && isLast && balance > 0n && balance + gross - next.op.action.amount >= expectedLeft(planOps) && rest >= terms.value.minWithdrawal && rest < next.op.action.amount) {
        const { claim: _, ...op } = next.op
        await journal.remove([op.id])
        await journal.add([{ ...op, action: { kind: 'withdraw', amount: rest }, state: 'planned' }])
        continue
      }
      const fee = gross - next.op.action.amount
      if (next.waitMs < -FEE_WAIT_MS && balance > 0n && balance + fee >= expectedLeft(planOps)) {
        await journal.run(next.op.id, { railBalance: balance, delta: -gross }, async () => {
          throw new RailError('refused', `${name}'s fee went up, so ${format(next.op.action.amount)} no longer fits`)
        })
      }
      show(`Waiting for ${name}.`)
      await sleep(RETRY_MS)
      continue
    }
    await journal.run(next.op.id, { railBalance: balance, delta: -gross }, () => session.withdrawTo(to, next.op.action.amount))
    // only a payment just sent: one recorded later may be money its owner has since taken out
    onPaid?.(next.op.action.amount)
  }
}
