import { MAGICBLOCK_LEVELS, type Op, planMagicBlock, type RailId } from '@shhh/rails'
import { address } from '@solana/kit'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GAS_LAMPORTS } from '@shhh/sdk'
import { answerWithin, arrivalCheck, byPlan, type Checked, checkedFor, depositShortfall, exitNeedsGas, expectedLeft, foldedInto, fundingRefusal, nextStep, offeredRails, ownerHash, railOf, recordedRail, RegionBlocked, refreshEvery, relayerCreatesAccount, stuckLeft, usdcAccountSetup } from './plans.ts'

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

describe('a MagicBlock plan', () => {
  it('reopens as MagicBlock, checks for its one arrival only once the slowest part is due, and clears once it arrived in full', () => {
    const [arrival] = planMagicBlock(100n * USDC, 'fast')
    const sent = arrival!.amount + arrival!.amount / 1_000n
    const moved = (delta: bigint) => ({ claim: { railBalance: 0n, delta, at: T } })
    const placed = deposit('done', { doneAt: T, action: { kind: 'deposit', amount: sent, plan: 'p', rail: 'magicblock', ownerHash: 'h' }, ...moved(sent) })
    const due: Op = { id: 'p:withdraw-0', atMs: arrival!.atMs, action: { kind: 'withdraw', amount: arrival!.amount }, state: 'planned' }
    expect(recordedRail([due, placed], 'h')).toBe('magicblock')
    expect(nextStep([placed, due], T)).toMatchObject({ kind: 'withdraw', waitMs: MAGICBLOCK_LEVELS.fast.maxDelayMs })
    const arrived = [placed, { ...due, state: 'done' as const, doneAt: T + 1, ...moved(-sent) }]
    expect(nextStep(arrived, T + 1)).toEqual({ kind: 'finished', refused: [] })
    expect(expectedLeft(arrived)).toBe(0n)
  })

  it('keeps checking a short arrival until a day after the window ends, then lets the plan finish as refused instead of blocking new plans', () => {
    const [arrival] = planMagicBlock(100n * USDC, 'max')
    const placed = deposit('done', { doneAt: T, action: { kind: 'deposit', amount: 0n, plan: 'p', rail: 'magicblock', ownerHash: 'h' } })
    const due: Op = { id: 'p:withdraw-0', atMs: arrival!.atMs, action: { kind: 'withdraw', amount: arrival!.amount }, state: 'planned' }
    const waitAt = (now: number) => (nextStep([placed, due], now) as { waitMs: number }).waitMs
    const windowEnd = T + MAGICBLOCK_LEVELS.max.maxDelayMs
    const day = 24 * 3_600_000
    expect(arrivalCheck(arrival!.amount, arrival!.amount - 1n, waitAt(windowEnd + day - 1))).toBe('waiting')
    expect(arrivalCheck(arrival!.amount, arrival!.amount - 1n, waitAt(windowEnd + day))).toBe('overdue')
    expect(arrivalCheck(arrival!.amount, arrival!.amount, waitAt(windowEnd + day))).toBe('arrived')
    expect(nextStep([placed, { ...due, state: 'refused' }], windowEnd + day)).toEqual({ kind: 'finished', refused: [{ ...due, state: 'refused' }] })
  })
})

describe('usdcAccountSetup and fundingRefusal', () => {
  const unasked = () => Promise.reject(new Error('looked up the alias'))

  it('offers the sponsor only on a rail whose relayer does not create the account, and never asks the alias RPC for Privacy Cash', async () => {
    expect(await usdcAccountSetup('cloak', async () => false)).toBe('sponsor')
    expect(await usdcAccountSetup('cloak', async () => true)).toBe('ready')
    expect(await usdcAccountSetup('privacy-cash', unasked)).toBe('ready')
    expect(await usdcAccountSetup('nimbus', unasked)).toBe('ready')
    expect(await usdcAccountSetup('magicblock', unasked)).toBe('ready')
  })

  it('refuses Cloak funding until the private account has a USDC account, pointing at the set-up, never Privacy Cash', async () => {
    expect(await fundingRefusal('cloak', async () => false)).toContain('use Set up for Cloak first')
    expect(await fundingRefusal('cloak', async () => true)).toBeUndefined()
    expect(await fundingRefusal('privacy-cash', unasked)).toBeUndefined()
    expect(await fundingRefusal('nimbus', unasked)).toBeUndefined()
  })
})

describe('relayerCreatesAccount', () => {
  it('lets the relayer create the destination account for Privacy Cash, Nimbus and MagicBlock, never while any Cloak exit plan is open', () => {
    expect(relayerCreatesAccount('privacy-cash', [])).toBe(true)
    expect(relayerCreatesAccount('privacy-cash', ['privacy-cash', undefined])).toBe(true)
    expect(relayerCreatesAccount('cloak', [])).toBe(false)
    expect(relayerCreatesAccount('privacy-cash', ['privacy-cash', 'cloak'])).toBe(false)
    expect(relayerCreatesAccount('nimbus', ['privacy-cash'])).toBe(true)
    expect(relayerCreatesAccount('nimbus', ['cloak'])).toBe(false)
    expect(relayerCreatesAccount('magicblock', ['privacy-cash'])).toBe(true)
    expect(relayerCreatesAccount('magicblock', ['cloak'])).toBe(false)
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

describe('answerWithin', () => {
  afterEach(() => vi.useRealTimers())

  it('gives up on an exit RPC that never answers, and its late answer never marks the destination checked', async () => {
    vi.useFakeTimers()
    const fresh = address('4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T')
    let checked: Checked | undefined
    let answer!: (accounts: null[]) => void
    const lookup = new Promise<null[]>((resolve) => (answer = resolve))
    const check = answerWithin(lookup, 10_000, 'the exit RPC').then(() => {
      checked = { wallet: fresh, rail: 'privacy-cash' }
    })
    const outcome = check.then(() => 'checked', (error: Error) => error.message)
    await vi.advanceTimersByTimeAsync(9_999)
    expect(await Promise.race([outcome, 'waiting'])).toBe('waiting')
    await vi.advanceTimersByTimeAsync(1)
    expect(await outcome).toMatch(/^the exit RPC did not answer/)
    answer([null, null])
    await vi.runAllTimersAsync()
    expect(checked).toBeUndefined()
  })

  it('passes an answer in time through, and a failing lookup keeps its own error', async () => {
    await expect(answerWithin(Promise.resolve('accounts'), 10_000, 'the exit RPC')).resolves.toBe('accounts')
    await expect(answerWithin(Promise.reject(new Error('fetch failed')), 10_000, 'the exit RPC')).rejects.toThrow('fetch failed')
  })
})

describe('refreshEvery', () => {
  afterEach(() => vi.useRealTimers())

  it('picks up USDC that arrived another way on the next tick, survives a failed read, and stops when the card unmounts', async () => {
    vi.useFakeTimers()
    const answers: (() => Promise<bigint>)[] = [async () => 1n, async () => Promise.reject(new Error('rpc down')), async () => 5n]
    const load = vi.fn(() => answers.shift()!())
    const shown: (bigint | undefined)[] = []
    const stop = refreshEvery(load, 30_000, (value) => shown.push(value))
    await vi.advanceTimersByTimeAsync(0)
    expect(shown).toEqual([1n])
    await vi.advanceTimersByTimeAsync(29_999)
    expect(load).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(shown).toEqual([1n, undefined, 5n])
    stop()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(load).toHaveBeenCalledTimes(3)
  })

  it('asks once and stops for good when the server geofences the region, but keeps retrying any other failure', async () => {
    vi.useFakeTimers()
    const blocked = vi.fn()
    const geofenced = vi.fn(async () => Promise.reject(new RegionBlocked()))
    const shown: unknown[] = []
    refreshEvery(geofenced, 60_000, (value) => shown.push(value), blocked)
    await vi.advanceTimersByTimeAsync(600_000)
    expect(geofenced).toHaveBeenCalledTimes(1)
    expect(blocked).toHaveBeenCalledTimes(1)
    expect(shown).toEqual([])
    const down = vi.fn(async () => Promise.reject(new Error('sponsor starting')))
    const stop = refreshEvery(down, 60_000, (value) => shown.push(value), blocked)
    await vi.advanceTimersByTimeAsync(120_000)
    stop()
    expect(down).toHaveBeenCalledTimes(3)
    expect(blocked).toHaveBeenCalledTimes(1)
  })

  it('never shows an answer that lands after the card unmounted or a plan changed state', async () => {
    let answer!: (value: bigint) => void
    const shown: (bigint | undefined)[] = []
    const stop = refreshEvery(() => new Promise<bigint>((resolve) => (answer = resolve)), 30_000, (value) => shown.push(value))
    stop()
    answer(7n)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(shown).toEqual([])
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

describe('stuckLeft', () => {
  const moved = (delta: bigint) => ({ claim: { railBalance: 0n, delta, at: T } })
  const privacyCash = { minWithdrawal: 2n * USDC, fee: (gross: bigint) => 357_632n + (gross * 35n) / 10_000n }
  const left = (amount: bigint) => [deposit('done', moved(10n * USDC)), chunk(0, 5, 'done', moved(amount - 10n * USDC))]

  it("names what a finished plan leaves behind when the rail can't pay it out after its fee and minimum", () => {
    expect(stuckLeft(left(490_000n), privacyCash)).toBe(490_000n)
    expect(stuckLeft(left(2n * USDC + 360_000n), privacyCash)).toBe(2n * USDC + 360_000n)
  })

  it('leaves a withdrawable rest or an empty plan alone, so the sweep button stays', () => {
    expect(stuckLeft(left(3n * USDC), privacyCash)).toBeUndefined()
    expect(stuckLeft(left(0n), privacyCash)).toBeUndefined()
  })

  it('never calls a Nimbus rest stuck, since one balance per wallet lets a later plan pay it out', () => {
    const nimbus = left(490_000n).map((op) => (op.action.kind === 'deposit' ? { ...op, action: { ...op.action, rail: 'nimbus' as const } } : op))
    expect(stuckLeft(nimbus, privacyCash)).toBeUndefined()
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
  const usdc = 100n * USDC

  it('refuses one unit of USDC short', () => {
    expect(depositShortfall(usdc + 1n, 'USDC', 'privacy-cash', { lamports: 2_000_000n, usdc })).toContain('less than')
  })

  it.each([
    ['privacy-cash', 2_000_000n, '0.002 SOL'],
    ['cloak', 4_000_000n, '0.004 SOL'],
    ['nimbus', 3_000_000n, '0.003 SOL'],
    ['magicblock', 5_500_000n, '0.0055 SOL'],
  ] as const)('refuses a %s deposit one lamport short of %s lamports', (rail, lamports, shown) => {
    expect(depositShortfall(usdc, 'USDC', rail, { lamports: lamports - 1n, usdc })).toContain(shown)
    expect(depositShortfall(usdc, 'USDC', rail, { lamports, usdc })).toBeUndefined()
  })

  it('needs a SOL deposit on top of the 0.002 SOL, and no USDC', () => {
    const sol = 30_000_000n
    expect(depositShortfall(sol, 'SOL', 'privacy-cash', { lamports: 32_000_000n, usdc: 0n })).toBeUndefined()
    expect(depositShortfall(sol, 'SOL', 'privacy-cash', { lamports: 31_999_999n, usdc })).toContain('0.032 SOL')
  })
})

describe('rail pickers', () => {
  it('offers Nimbus only with a gateway token, and MagicBlock always', () => {
    expect(offeredRails(undefined)).toEqual(['privacy-cash', 'cloak', 'magicblock'])
    expect(offeredRails('token')).toEqual(['privacy-cash', 'cloak', 'nimbus', 'magicblock'])
  })
})

describe('exitNeedsGas', () => {
  it('buys SOL under 0.005 SOL whatever the rail', () => {
    expect(exitNeedsGas(4_999_999n, [])).toBe(true)
    expect(exitNeedsGas(4_999_999n, ['privacy-cash'])).toBe(true)
    expect(exitNeedsGas(5_000_000n, ['privacy-cash', 'cloak', 'nimbus'])).toBe(false)
  })

  it('asks for it under 0.0055 SOL when MagicBlock is picked or an open plan still has to deposit through it', () => {
    expect(exitNeedsGas(5_499_999n, ['magicblock'])).toBe(true)
    expect(exitNeedsGas(5_499_999n, ['privacy-cash', 'magicblock'])).toBe(true)
    expect(exitNeedsGas(5_499_999n, ['privacy-cash', undefined])).toBe(false)
    expect(exitNeedsGas(5_500_000n, ['magicblock'])).toBe(false)
  })

  it("covers one MagicBlock exit with the SOL it buys, and buys again after MagicBlock's charge and fee", () => {
    expect(exitNeedsGas(GAS_LAMPORTS, ['magicblock'])).toBe(false)
    expect(exitNeedsGas(GAS_LAMPORTS - 4_539_280n - 5_000n, ['magicblock'])).toBe(true)
  })
})
