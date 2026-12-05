import type { Op } from '@nameless/rails'
import { describe, expect, it, vi } from 'vitest'

vi.mock('./config.ts', () => ({ SERVER_URL: 'https://server.example' }))
const { planStatus } = await import('./plan.ts')

const op = (id: string, state: Op['state']): Op =>
  id === 'deposit'
    ? { id, atMs: 0, action: { kind: 'deposit', amount: 10n, plan: 'p' }, state }
    : { id, atMs: 0, action: { kind: 'withdraw', amount: 5n }, state }

describe('planStatus', () => {
  it('stalls a plan whose deposit failed instead of offering to continue withdrawals that can never run', () => {
    expect(planStatus([op('deposit', 'failed'), op('withdraw-0', 'planned')])).toEqual({ stalled: true, unknown: false, refused: false, pending: false, finished: false })
    expect(planStatus([op('deposit', 'refused'), op('withdraw-0', 'planned')]).pending).toBe(false)
  })

  it('never lets an unknown deposit be discarded or counted as finished', () => {
    expect(planStatus([op('deposit', 'unknown'), op('withdraw-0', 'planned')])).toMatchObject({ stalled: false, unknown: true, finished: false })
  })

  it('never calls a plan finished when the rail refused one of its withdrawals', () => {
    expect(planStatus([op('deposit', 'done'), op('withdraw-0', 'refused')])).toMatchObject({ refused: true, pending: false, finished: false })
  })

  it('continues after a failed withdrawal and finishes only when every withdrawal is done', () => {
    expect(planStatus([op('deposit', 'done'), op('withdraw-0', 'failed')])).toMatchObject({ pending: true, finished: false })
    expect(planStatus([op('deposit', 'done'), op('withdraw-0', 'done')])).toMatchObject({ pending: false, finished: true })
  })
})
