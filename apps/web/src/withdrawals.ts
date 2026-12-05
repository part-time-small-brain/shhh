import { grossFor } from '@nameless/core'
import { type Journal, type Op, RailError, type RailSession } from '@nameless/rails'
import type { Address } from '@solana/kit'
import { arrivalCheck, byPlan, nextStep } from './plans.ts'

const RETRY_MS = 30_000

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
}

export async function runWithdrawals(plan: string, { journal, session, name, to, format, live, show, showOps }: Run) {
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
          ? `${name} pays out by itself within ${minutes} min; this tab only checks that it arrived. You can close it and come back.`
          : `Next withdrawal in ${minutes} min. Keep this tab open.`,
      )
      await sleep(Math.min(next.waitMs, RETRY_MS))
      continue
    }
    const gross = grossFor(next.op.action.amount, (await session.terms()).fee)
    if (session.arrived) {
      const deposit = planOps.find((op) => op.action.kind === 'deposit')?.claim?.signed?.signature
      if (!deposit) throw new Error('the deposit has no recorded signature to check arrivals against')
      const expected = next.op.action.amount
      const arrived = await session.arrived(to, deposit)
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
    const balance = await session.balance()
    if (balance < gross) {
      show(`Waiting for ${name} to show the funds for the next withdrawal. Keep this tab open.`)
      await sleep(RETRY_MS)
      continue
    }
    await journal.run(next.op.id, { railBalance: balance, delta: -gross }, () => session.withdrawTo(to, next.op.action.amount))
  }
}
