import type { Op, RailId } from '@nameless/rails'
import { address } from '@solana/kit'
import { describe, expect, it } from 'vitest'
import { byPlan, type Checked, checkedFor, depositShortfall, EXIT_RAILS, expectedLeft, foldedInto, fundingRails, fundingRefusal, nextStep, ownerHash, railOf, recordedRail, relayerCreatesAccount, usdcAccountSetup } from './plans.ts'

const MINUTE = 60_000
const T = 1_765_000_000_000
const USDC = 1_000_000n
const deposit = (state: Op['state'], extra: Partial<Op> = {}): Op => ({
  id: 'p:deposit',
  atMs: 0,
  action: { kind: 'deposit', amount: 100n * USDC, plan: 'p', rail: 'privacy-cash', ownerHash: 'h' },
  state,
  ...extra,
})
const chunk = (i: number, atMinutes: number, state: Op['state'], extra: Partial<Op> = {}): Op => ({
  id: `p:withdraw-${i}`,
  atMs: atMinutes * MINUTE,
  action: { kind: 'withdraw', amount: 20n * USDC },
  state,
  ...extra,
})
const claimed = (at: number) => ({ claim: { railBalance: 0n, delta: 0n, at } })

describe('nextStep', () => {
  it('offers the deposit again for a planned or failed deposit, and discarding only while no withdrawal was ever claimed', () => {
    expect(nextStep([deposit('planned'), chunk(0, 5, 'planned')], T)).toEqual({ kind: 'deposit', discardable: true })
    expect(nextStep([deposit('failed', claimed(T)), chunk(0, 5, 'planned')], T)).toEqual({ kind: 'deposit', discardable: true })
    expect(nextStep([deposit('failed'), chunk(0, 5, 'failed', claimed(T))], T)).toEqual({ kind: 'deposit', discardable: false })
  })

  it('settles before anything else when a reload left an op unknown or one is still submitting', () => {
    const due = chunk(1, 10, 'planned')
    expect(nextStep([deposit('done', { doneAt: T }), chunk(0, 5, 'unknown'), due], T + 60 * MINUTE)).toEqual({ kind: 'settle' })
    expect(nextStep([deposit('unknown'), chunk(0, 5, 'planned')], T)).toEqual({ kind: 'settle' })
    expect(nextStep([deposit('done', { doneAt: T }), chunk(0, 5, 'submitting')], T)).toEqual({ kind: 'settle' })
  })

  it('waits each chunk its own gap after the previous one landed, so overdue chunks never go back to back', () => {
    const plan = [deposit('done', { doneAt: T }), chunk(0, 5, 'planned'), chunk(1, 12, 'planned')]
    expect(nextStep(plan, T + MINUTE)).toMatchObject({ op: { id: 'p:withdraw-0' }, waitMs: 4 * MINUTE })
    const afterSleep = T + 600 * MINUTE
    expect(nextStep(plan, afterSleep)).toMatchObject({ op: { id: 'p:withdraw-0' }, waitMs: -595 * MINUTE })
    plan[1] = chunk(0, 5, 'done', { doneAt: afterSleep })
    expect(nextStep(plan, afterSleep + 1)).toMatchObject({ op: { id: 'p:withdraw-1' }, waitMs: 7 * MINUTE - 1 })
  })

  it('reads the order from the schedule, not the journal key order', () => {
    const plan = [deposit('done', { doneAt: T }), chunk(10, 50, 'planned'), chunk(2, 20, 'planned')]
    expect(nextStep(plan, T)).toMatchObject({ op: { id: 'p:withdraw-2' } })
  })

  it('retries a failed chunk before any later one', () => {
    const plan = [deposit('done', { doneAt: T }), chunk(0, 5, 'failed', claimed(T + 5 * MINUTE)), chunk(1, 6, 'planned')]
    expect(nextStep(plan, T + 6 * MINUTE)).toMatchObject({ op: { id: 'p:withdraw-0' }, waitMs: -MINUTE })
  })

  it('times the chunk after a refused one from the refusal and reports refused chunks when the plan ends', () => {
    const refused = chunk(0, 5, 'refused', claimed(T + 30 * MINUTE))
    const plan = [deposit('done', { doneAt: T }), refused, chunk(1, 12, 'planned')]
    expect(nextStep(plan, T + 30 * MINUTE)).toMatchObject({ op: { id: 'p:withdraw-1' }, waitMs: 7 * MINUTE })
    plan[2] = chunk(1, 12, 'done', { doneAt: T + 40 * MINUTE })
    expect(nextStep(plan, T + 40 * MINUTE)).toEqual({ kind: 'finished', refused: [refused] })
  })

  it('schedules a leftover sweep from the last withdrawal, however long ago it landed', () => {
    const plan = [deposit('done', { doneAt: T }), chunk(0, 5, 'done', { doneAt: T + 5 * MINUTE }), chunk(1, 25, 'planned')]
    expect(nextStep(plan, T + 6 * MINUTE)).toMatchObject({ op: { id: 'p:withdraw-1' }, waitMs: 19 * MINUTE })
    expect(nextStep(plan, T + 3 * 24 * 60 * MINUTE)).toMatchObject({ op: { id: 'p:withdraw-1' }, waitMs: (25 - 3 * 24 * 60) * MINUTE })
  })
})

describe('byPlan', () => {
  it('keeps two plans apart so a finished one never blocks or feeds the next', () => {
    const other = (op: Op): Op => ({ ...op, id: op.id.replace('p:', 'q:') })
    const plans = byPlan([deposit('done', { doneAt: T }), chunk(0, 5, 'done', { doneAt: T }), other(deposit('planned')), other(chunk(0, 5, 'planned'))])
    expect([...plans.keys()]).toEqual(['p', 'q'])
    expect(nextStep(plans.get('p')!, T)).toEqual({ kind: 'finished', refused: [] })
    expect(nextStep(plans.get('q')!, T)).toEqual({ kind: 'deposit', discardable: true })
  })
})

describe('railOf', () => {
  it("reads a plan's rail from its deposit op, whatever rail is picked now, so a reload resumes on the right one", () => {
    const cloakDeposit = deposit('done', { action: { kind: 'deposit', amount: 100n * USDC, plan: 'p', rail: 'cloak', ownerHash: 'h' } })
    expect(railOf([chunk(0, 5, 'planned'), cloakDeposit])).toBe('cloak')
    expect(railOf([deposit('planned'), chunk(0, 5, 'planned')])).toBe('privacy-cash')
    expect(railOf([chunk(0, 5, 'planned')])).toBeUndefined()
  })
})

describe('recordedRail', () => {
  const cloakDeposit = deposit('done', { action: { kind: 'deposit', amount: 100n * USDC, plan: 'p', rail: 'cloak', ownerHash: 'h' } })

  it('reopens the rail the deposit recorded', () => {
    expect(recordedRail([chunk(0, 5, 'planned'), cloakDeposit], 'h')).toBe('cloak')
  })

  it('refuses a plan started from another wallet, or one with no deposit op', () => {
    expect(() => recordedRail([cloakDeposit], 'other')).toThrow('different wallet')
    expect(() => recordedRail([chunk(0, 5, 'planned')], 'h')).toThrow('different wallet')
  })
})

describe('usdcAccountSetup and fundingRefusal', () => {
  const unasked = () => Promise.reject(new Error('looked up the alias'))

  it('offers the sponsor only on a rail whose relayer does not create the account, and never asks the alias RPC for Privacy Cash', async () => {
    expect(await usdcAccountSetup('cloak', async () => false)).toBe('sponsor')
    expect(await usdcAccountSetup('cloak', async () => true)).toBe('ready')
    expect(await usdcAccountSetup('privacy-cash', unasked)).toBe('ready')
    expect(await usdcAccountSetup('nimbus', unasked)).toBe('ready')
  })

  it('refuses Cloak funding until the private account has a USDC account, pointing at the set-up, never Privacy Cash', async () => {
    expect(await fundingRefusal('cloak', async () => false)).toContain('use Set up for Cloak first')
    expect(await fundingRefusal('cloak', async () => true)).toBeUndefined()
    expect(await fundingRefusal('privacy-cash', unasked)).toBeUndefined()
    expect(await fundingRefusal('nimbus', unasked)).toBeUndefined()
  })
})

describe('relayerCreatesAccount', () => {
  it('lets the relayer create the destination account only for Privacy Cash, and not while any Cloak exit plan is open', () => {
    expect(relayerCreatesAccount('privacy-cash', [])).toBe(true)
    expect(relayerCreatesAccount('privacy-cash', ['privacy-cash', undefined])).toBe(true)
    expect(relayerCreatesAccount('cloak', [])).toBe(false)
    expect(relayerCreatesAccount('privacy-cash', ['privacy-cash', 'cloak'])).toBe(false)
  })
})

describe('checkedFor', () => {
  it('drops a destination checked while the user switched rails, so a Privacy Cash check never passes a Cloak exit', async () => {
    const fresh = address('4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T')
    let rail: RailId = 'privacy-cash'
    let answer!: () => void
    const lookup = new Promise<void>((resolve) => (answer = resolve))
    const check = async (): Promise<Checked> => {
      const startedOn = rail
      await lookup
      return { wallet: fresh, rail: startedOn }
    }
    const running = check()
    rail = 'cloak'
    answer()
    expect(checkedFor(await running, rail)).toBeUndefined()
    expect(checkedFor(await running, 'privacy-cash')).toBe(fresh)
  })
})

describe('foldedInto', () => {
  const OWNER = '97rSMQUukMDjA7PYErccyx7ZxbHvSDaeXp2ig5BwSrTf'
  const plan = async (id: string, rail: RailId, owner: string, last: Op['state']): Promise<Op[]> => [
    { id: `${id}:deposit`, atMs: 0, action: { kind: 'deposit', amount: 100n * USDC, plan: id, rail, ownerHash: await ownerHash(id, owner) }, state: 'done', doneAt: T },
    { id: `${id}:withdraw-0`, atMs: 5 * MINUTE, action: { kind: 'withdraw', amount: 20n * USDC }, state: last },
  ]

  it("folds this wallet's finished Nimbus plans into a new one, whose balance they share, never another wallet's, a running one or another rail's", async () => {
    const finished = await plan('a', 'nimbus', OWNER, 'done')
    const ops = [
      ...finished,
      ...(await plan('b', 'nimbus', '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM', 'done')),
      ...(await plan('c', 'nimbus', OWNER, 'planned')),
      ...(await plan('d', 'cloak', OWNER, 'done')),
    ]
    expect(await foldedInto('nimbus', ops, OWNER)).toEqual(finished)
    expect(await foldedInto('cloak', ops, OWNER)).toEqual([])
  })
})

describe('expectedLeft', () => {
  it('counts only what moved, so an empty rail read cannot pass for a drained plan', () => {
    const moved = (delta: bigint) => ({ claim: { railBalance: 0n, delta, at: T } })
    const plan = [
      deposit('done', moved(100n * USDC)),
      chunk(0, 5, 'done', moved(-60n * USDC)),
      chunk(1, 10, 'refused', moved(-30n * USDC)),
      chunk(2, 15, 'failed', moved(-30n * USDC)),
      chunk(3, 20, 'done', moved(-39n * USDC)),
    ]
    expect(expectedLeft(plan)).toBe(USDC)
    expect(expectedLeft([...plan, chunk(4, 30, 'done', moved(-USDC))])).toBe(0n)
  })
})

describe('ownerHash', () => {
  it('never stores the address and differs per plan', async () => {
    const owner = '97rSMQUukMDjA7PYErccyx7ZxbHvSDaeXp2ig5BwSrTf'
    const hash = await ownerHash('plan-a', owner)
    expect(hash).toMatch(/^[0-9a-f]{64}$/)
    expect(hash).toBe(await ownerHash('plan-a', owner))
    expect(hash).not.toBe(await ownerHash('plan-b', owner))
    expect(hash).not.toBe(await ownerHash('plan-a', '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM'))
  })
})

describe('depositShortfall', () => {
  const enough = { lamports: 2_000_000n, usdc: 100n * USDC }

  it('allows a wallet holding exactly the deposit and 0.002 SOL', () => {
    expect(depositShortfall(100n * USDC, 'USDC', 'privacy-cash', enough)).toBeUndefined()
  })

  it('refuses one unit of USDC or one lamport short', () => {
    expect(depositShortfall(100n * USDC + 1n, 'USDC', 'privacy-cash', enough)).toContain('less than')
    expect(depositShortfall(100n * USDC, 'USDC', 'privacy-cash', { ...enough, lamports: 1_999_999n })).toContain('0.002 SOL')
  })

  it('needs a SOL deposit on top of the 0.002 SOL, and no USDC', () => {
    const sol = 30_000_000n
    expect(depositShortfall(sol, 'SOL', 'privacy-cash', { lamports: 32_000_000n, usdc: 0n })).toBeUndefined()
    expect(depositShortfall(sol, 'SOL', 'privacy-cash', { lamports: 31_999_999n, usdc: 100n * USDC })).toContain('0.032 SOL')
  })

  it("keeps 0.004 SOL for a Cloak deposit, which pays rent for the rail's own accounts", () => {
    expect(depositShortfall(100n * USDC, 'USDC', 'cloak', enough)).toContain('0.004 SOL')
    expect(depositShortfall(100n * USDC, 'USDC', 'cloak', { ...enough, lamports: 4_000_000n })).toBeUndefined()
  })

  it("keeps 0.003 SOL for a Nimbus deposit, which registers the wallet and pays its platform wallet's USDC account rent", () => {
    expect(depositShortfall(100n * USDC, 'USDC', 'nimbus', enough)).toContain('0.003 SOL')
    expect(depositShortfall(100n * USDC, 'USDC', 'nimbus', { ...enough, lamports: 3_000_000n })).toBeUndefined()
  })
})

describe('rail pickers', () => {
  it('leaves Nimbus out of funding unless the build has a gateway token, and out of every exit', () => {
    expect(fundingRails(undefined)).toEqual(['privacy-cash', 'cloak'])
    expect(fundingRails('token')).toEqual(['privacy-cash', 'cloak', 'nimbus'])
    expect(EXIT_RAILS).toEqual(['privacy-cash', 'cloak'])
  })
})
