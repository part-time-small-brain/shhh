import { type Journal, type Op, type RailSession, ReloadNeeded } from '@shhh/rails'
import { address } from '@solana/kit'
import { describe, expect, it, vi } from 'vitest'
import { runWithdrawals } from './withdrawals.ts'

const USDC = 1_000_000n
const TO = address('4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T')

function memoryJournal(ops: Op[]): Journal {
  return {
    resume: async () => ops,
    async run(id, expected, send) {
      const op = ops.find((candidate) => candidate.id === id)!
      op.claim = { ...expected, at: Date.now() }
      await send(async () => {}, false)
      op.state = 'done'
      op.doneAt = Date.now()
    },
  } as Journal
}

describe('runWithdrawals', () => {
  it('waits out a lost connection and still pays, but stops when a payment itself fails', async () => {
    vi.useFakeTimers()
    const ops: Op[] = [
      { id: 'p:deposit', atMs: 0, action: { kind: 'deposit', amount: 100n * USDC, plan: 'p', rail: 'cloak', ownerHash: 'h' }, state: 'done', doneAt: 0 },
      { id: 'p:withdraw-0', atMs: 0, action: { kind: 'withdraw', amount: 40n * USDC }, state: 'planned' },
    ]
    const offline = new Error('Failed to fetch')
    const terms = { minWithdrawal: 0n, fee: () => USDC }
    const withdrawTo = vi.fn(async () => 'tx')
    const session = { terms: vi.fn(async () => terms).mockRejectedValueOnce(offline), balance: vi.fn(async () => 100n * USDC).mockRejectedValueOnce(offline), withdrawTo } as unknown as RailSession
    const run = () => runWithdrawals('p', { journal: memoryJournal(ops), session, name: 'Cloak', to: TO, format: String, live: () => true, show: () => {}, showOps: () => {} })
    const paid = run()
    await vi.advanceTimersByTimeAsync(60_000)
    await paid
    expect(withdrawTo).toHaveBeenCalledOnce()
    ops[1]!.state = 'planned'
    withdrawTo.mockRejectedValueOnce(offline)
    await expect(run()).rejects.toThrow('Failed to fetch')
    vi.mocked(session.terms).mockRejectedValueOnce(new ReloadNeeded('reload this page'))
    await expect(run()).rejects.toThrow('reload this page')
    vi.useRealTimers()
  })

  it('records each chunk at the fee the rail charges when it is sent, so a fee change mid-plan still settles by balance after a reload', async () => {
    const ops: Op[] = [
      { id: 'p:deposit', atMs: 0, action: { kind: 'deposit', amount: 100n * USDC, plan: 'p', rail: 'cloak', ownerHash: 'h' }, state: 'done', doneAt: 0 },
      { id: 'p:withdraw-0', atMs: 0, action: { kind: 'withdraw', amount: 40n * USDC }, state: 'planned' },
      { id: 'p:withdraw-1', atMs: 0, action: { kind: 'withdraw', amount: 40n * USDC }, state: 'planned' },
    ]
    let railBalance = 100n * USDC
    let flatFee = USDC
    const balances: bigint[] = []
    const paid: bigint[] = []
    const session: RailSession = {
      async terms() {
        const charged = flatFee
        return { minWithdrawal: 0n, fee: () => charged }
      },
      balance: async () => railBalance,
      deposit: async () => '',
      async withdrawTo(_, amount) {
        railBalance -= amount + flatFee
        balances.push(railBalance)
        flatFee = 3n * USDC
        return 'tx'
      },
    }
    await runWithdrawals('p', { journal: memoryJournal(ops), session, name: 'Cloak', to: TO, format: String, live: () => true, show: () => {}, showOps: () => {}, onPaid: (amount) => paid.push(amount) })
    expect(paid).toEqual([40n * USDC, 40n * USDC])
    const settled = ops.slice(1).map((op) => op.claim!.railBalance + op.claim!.delta)
    expect(settled).toEqual(balances)
    expect(balances).toEqual([59n * USDC, 16n * USDC])
  })

  it('stops a payment the rail fee outgrew for an hour so the rest can be withdrawn, but keeps waiting while the fee may dip or the balance lags', async () => {
    vi.useFakeTimers()
    const start = Date.now()
    const ops: Op[] = [
      { id: 'p:deposit', atMs: 0, action: { kind: 'deposit', amount: 50n * USDC, plan: 'p', rail: 'privacy-cash', ownerHash: 'h' }, state: 'done', claim: { railBalance: 0n, delta: 50n * USDC, at: start }, doneAt: start },
      { id: 'p:withdraw-0', atMs: 0, action: { kind: 'withdraw', amount: 48n * USDC }, state: 'planned' },
    ]
    const withdrawTo = vi.fn(async () => 'tx')
    const balance = vi.fn(async () => (Date.now() - start < 7_200_000 ? 20n : 50n) * USDC)
    const session = { terms: async () => ({ minWithdrawal: 0n, fee: () => 3n * USDC }), balance, withdrawTo } as unknown as RailSession
    const run = runWithdrawals('p', { journal: memoryJournal(ops), session, name: 'Privacy Cash', to: TO, format: String, live: () => true, show: () => {}, showOps: () => {} })
    const stopped = expect(run).rejects.toMatchObject({ outcome: 'refused' })
    await vi.advanceTimersByTimeAsync(7_100_000)
    expect(ops[1]!.claim).toBeUndefined()
    await vi.advanceTimersByTimeAsync(200_000)
    await stopped
    expect(withdrawTo).not.toHaveBeenCalled()

    const fee = { now: 3n * USDC }
    ops[1] = { id: 'p:withdraw-0', atMs: 0, action: { kind: 'withdraw', amount: 48n * USDC }, state: 'planned' }
    ops[0]!.doneAt = Date.now()
    const dipping = { terms: async () => ({ minWithdrawal: 0n, fee: () => fee.now }), balance: async () => 50n * USDC, withdrawTo } as unknown as RailSession
    const paid = runWithdrawals('p', { journal: memoryJournal(ops), session: dipping, name: 'Privacy Cash', to: TO, format: String, live: () => true, show: () => {}, showOps: () => {} })
    await vi.advanceTimersByTimeAsync(3_000_000)
    fee.now = USDC
    await vi.advanceTimersByTimeAsync(60_000)
    await paid
    expect(withdrawTo).toHaveBeenCalledOnce()
    vi.useRealTimers()
  })

  it('reports no payment for a rail that pays by itself, since its money may already have been moved or taken out', async () => {
    const ops: Op[] = [
      { id: 'p:deposit', atMs: 0, action: { kind: 'deposit', amount: 50n * USDC, plan: 'p', rail: 'magicblock', ownerHash: 'h' }, state: 'done', claim: { railBalance: 0n, delta: 50n * USDC, at: 0, signed: { signature: 's', lastValidBlockHeight: 0 } }, doneAt: 0 },
      { id: 'p:withdraw-0', atMs: 0, action: { kind: 'withdraw', amount: 48n * USDC }, state: 'planned' },
    ]
    const session = { terms: async () => ({ minWithdrawal: 0n, fee: () => 0n }), arrived: async () => ({ amount: 48n * USDC, tx: 'tx' }) } as unknown as RailSession
    const onPaid = vi.fn()
    await runWithdrawals('p', { journal: memoryJournal(ops), session, name: 'MagicBlock', to: TO, format: String, live: () => true, show: () => {}, showOps: () => {}, onPaid })
    expect(ops[1]!.state).toBe('done')
    expect(onPaid).not.toHaveBeenCalled()
  })

  it("pays an exit's last payment out of what is really there when the fee rose, at once and only then", async () => {
    const ops: Op[] = [
      { id: 'p:deposit', atMs: 0, action: { kind: 'deposit', amount: 10n * USDC, plan: 'p', rail: 'privacy-cash', ownerHash: 'h' }, state: 'done', claim: { railBalance: 0n, delta: 10n * USDC, at: 0 }, doneAt: 0 },
      { id: 'p:withdraw-0', atMs: 0, action: { kind: 'withdraw', amount: 9_600_000n }, state: 'planned' },
    ]
    const journal = { ...memoryJournal(ops), remove: async ([id]: readonly string[]) => void ops.splice(ops.findIndex((op) => op.id === id), 1), add: async (added: Op[]) => void ops.push(...added) } as Journal
    const withdrawTo = vi.fn(async () => 'tx')
    const session = { terms: async () => ({ minWithdrawal: 2n * USDC, fee: () => 410_000n }), balance: async () => 10n * USDC, withdrawTo } as unknown as RailSession
    await runWithdrawals('p', { journal, session, name: 'Privacy Cash', to: TO, format: String, live: () => true, show: () => {}, showOps: () => {}, paysOutAll: true })
    expect(withdrawTo.mock.calls).toEqual([[TO, 9_590_000n]])
    expect(ops.map(({ state }) => state)).toEqual(['done', 'done'])
  })
})
