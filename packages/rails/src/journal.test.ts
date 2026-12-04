import 'fake-indexeddb/auto'
import type { Connection, SignatureStatus } from '@solana/web3.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type Op, openJournal } from './journal.ts'
import { RailError } from './rail.ts'

let dbCount = 0
const freshName = () => `journal-${dbCount++}`
const planned = (id: string, amount = 400_000_000n): Op => ({ id, atMs: 0, action: { kind: 'withdraw', amount }, state: 'planned' })
const deposit = (id: string): Op => ({ id, atMs: 0, action: { kind: 'deposit', amount: 500_000_000n, plan: 'plan-1' }, state: 'planned' })
const GROSS = 401_809_149n
const claim = { railBalance: 1_000_000_000n, delta: -GROSS }
const SIGNED = { signature: '5'.repeat(88), lastValidBlockHeight: 1_000 }
const opOf = async (name: string, id: string) => (await (await openJournal(name)).resume()).find((op) => op.id === id)
const stateOf = async (name: string, id: string) => (await opOf(name, id))?.state
const LATER = 5 * 60_000

function chain(height: number, status: Partial<SignatureStatus> | null = null) {
  const owner = {
    getBlockHeight: vi.fn(async () => height),
    getSignatureStatuses: vi.fn(async () => ({ context: { slot: 0 }, value: [status as SignatureStatus | null] })),
  }
  return owner as typeof owner & Pick<Connection, 'getBlockHeight' | 'getSignatureStatuses'>
}

async function lost(name: string, op = planned('a'), signed?: typeof SIGNED) {
  const journal = await openJournal(name)
  await journal.add([op])
  await journal
    .run(op.id, claim, async (onSigned) => {
      if (signed) await onSigned(signed)
      throw new RailError('unknown', 'may have landed')
    })
    .catch(() => {})
  return openJournal(name)
}

describe('journal', () => {
  afterEach(() => vi.restoreAllMocks())

  it('a reload while a deposit is in flight marks it unknown with its signed tx and never sends it again', async () => {
    const name = freshName()
    const tab = await openJournal(name)
    await tab.add([deposit('a')])
    let sends = 0
    let sending!: () => void
    const started = new Promise<void>((resolve) => (sending = resolve))
    void tab.run('a', claim, async (onSigned) => {
      sends++
      await onSigned(SIGNED)
      sending()
      return new Promise(() => {})
    })
    await started

    const reloaded = await openJournal(name)
    expect((await reloaded.resume()).find((op) => op.id === 'a')).toMatchObject({ state: 'unknown', claim: { ...claim, signed: SIGNED } })
    await expect(reloaded.run('a', claim, async () => sends++)).rejects.toThrow('op a is unknown')
    expect(sends).toBe(1)
  })

  it('sends once when the same op is run twice, in sequence or at the same time', async () => {
    const journal = await openJournal(freshName())
    await journal.add([planned('a'), planned('b')])
    let sends = 0
    const send = async () => void sends++

    await journal.run('a', claim, send)
    await expect(journal.run('a', claim, send)).rejects.toThrow('is done')
    const racing = await Promise.allSettled([journal.run('b', claim, send), journal.run('b', claim, send)])
    expect(racing.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(sends).toBe(2)
  })

  it('runs nothing else while an op is unknown or still submitting', async () => {
    const name = freshName()
    const tab = await openJournal(name)
    await tab.add([planned('a'), planned('b')])
    let sends = 0
    void tab.run('a', claim, () => new Promise(() => sends++))
    await vi.waitFor(() => expect(sends).toBe(1))
    await expect(tab.run('b', claim, async () => sends++)).rejects.toThrow('op a is submitting')
    const reloaded = await openJournal(name)
    await reloaded.resume()
    await expect(reloaded.run('b', claim, async () => sends++)).rejects.toThrow('op a is unknown')
    expect(sends).toBe(1)
  })

  it('retries a failed op but never a refused one', async () => {
    const name = freshName()
    const journal = await openJournal(name)
    await journal.add([planned('a'), planned('b')])
    const failing = (outcome: 'failed' | 'refused') => async () => {
      throw new RailError(outcome, outcome)
    }
    await journal.run('a', claim, failing('failed')).catch(() => {})
    await journal.run('b', claim, failing('refused')).catch(() => {})
    await journal.run('a', claim, async () => {})
    expect(await stateOf(name, 'a')).toBe('done')
    await expect(journal.run('b', claim, async () => {})).rejects.toThrow('is refused')
  })

  it('refuses to add an op whose id already exists and keeps the original', async () => {
    const name = freshName()
    const journal = await openJournal(name)
    await journal.add([planned('a')])
    await journal.run('a', claim, async () => {})
    await expect(journal.add([planned('b'), planned('a', 1n)])).rejects.toMatchObject({ name: 'ConstraintError' })
    expect(await (await openJournal(name)).resume()).toMatchObject([{ id: 'a', state: 'done', action: { amount: 400_000_000n } }])
  })

  it('does not bring back an op cleared while it was being sent', async () => {
    const name = freshName()
    const journal = await openJournal(name)
    await journal.add([deposit('a')])
    await journal.run('a', claim, async (onSigned) => {
      await journal.clear()
      await onSigned(SIGNED)
    })
    expect(await (await openJournal(name)).resume()).toEqual([])
  })

  it.each([
    [new RailError('refused', 'screened'), 'refused'],
    [new RailError('failed', 'failed on-chain'), 'failed'],
    [new RailError('unknown', 'may have landed'), 'unknown'],
    [new Error('network dropped mid-request'), 'unknown'],
  ] as const)('records %s as %s, rethrows it and never returns the op to planned', async (error, state) => {
    const name = freshName()
    const journal = await openJournal(name)
    await journal.add([planned('a')])
    await expect(
      journal.run('a', claim, async () => {
        throw error
      }),
    ).rejects.toBe(error)
    expect(await stateOf(name, 'a')).toBe(state)
  })

  it('records when an op was done so the schedule survives a reload', async () => {
    const name = freshName()
    const journal = await openJournal(name)
    await journal.add([planned('a')])
    vi.spyOn(Date, 'now').mockReturnValue(1_765_000_000_000)
    await journal.run('a', claim, async () => {})
    vi.restoreAllMocks()
    expect(await opOf(name, 'a')).toMatchObject({ state: 'done', doneAt: 1_765_000_000_000 })
  })

  describe('settle a withdrawal', () => {
    const owner = chain(0)

    it('marks it done when the rail balance moved by exactly its delta, with doneAt', async () => {
      const name = freshName()
      const journal = await lost(name)
      vi.spyOn(Date, 'now').mockReturnValue(1_765_000_000_000)
      expect(await journal.settle('a', { railBalance: claim.railBalance - GROSS, owner })).toBe('done')
      vi.restoreAllMocks()
      expect(await opOf(name, 'a')).toMatchObject({ state: 'done', doneAt: 1_765_000_000_000 })
      await expect(journal.settle('a', { railBalance: claim.railBalance, owner })).rejects.toThrow('not unknown')
    })

    it('marks an unchanged balance failed only once the tx can no longer land', async () => {
      const name = freshName()
      const journal = await lost(name)
      expect(await journal.settle('a', { railBalance: claim.railBalance, owner })).toBe('unknown')
      expect(await stateOf(name, 'a')).toBe('unknown')
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + LATER)
      expect(await journal.settle('a', { railBalance: claim.railBalance, owner })).toBe('failed')
      expect(await stateOf(name, 'a')).toBe('failed')
    })

    it.each([
      ['an off-by-one balance', claim.railBalance - GROSS + 1n],
      ['the inputs spent but the change not yet indexed', claim.railBalance - 1_000_000_000n],
      ['a balance that moved the wrong way', claim.railBalance + GROSS],
    ])('leaves it unknown for %s', async (_, railBalance) => {
      const name = freshName()
      const journal = await lost(name)
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 12 * LATER)
      expect(await journal.settle('a', { railBalance, owner })).toBe('unknown')
      expect(await stateOf(name, 'a')).toBe('unknown')
    })

    it('refuses to settle an op that was never sent', async () => {
      const journal = await openJournal(freshName())
      await journal.add([planned('a')])
      await expect(journal.settle('a', { railBalance: claim.railBalance, owner })).rejects.toThrow('not unknown')
    })
  })

  describe('settle a deposit', () => {
    it.each([
      ['confirmed', { confirmationStatus: 'confirmed', err: null }, 0, 'done'],
      ['finalized', { confirmationStatus: 'finalized', err: null }, 2_000, 'done'],
      ['confirmed with an error', { confirmationStatus: 'confirmed', err: { InstructionError: [0, 'Custom'] } }, 0, 'failed'],
      ['only processed', { confirmationStatus: 'processed', err: null }, 2_000, 'unknown'],
      ['not found before its blockhash expired', null, SIGNED.lastValidBlockHeight, 'unknown'],
      ['not found after its blockhash expired', null, SIGNED.lastValidBlockHeight + 1, 'failed'],
    ] as const)('when its signed tx is %s it is %s', async (_, status, height, state) => {
      const name = freshName()
      const journal = await lost(name, deposit('a'), SIGNED)
      const owner = chain(height, status as Partial<SignatureStatus> | null)
      expect(await journal.settle('a', { railBalance: 0n, owner })).toBe(state)
      expect(owner.getSignatureStatuses).toHaveBeenCalledWith([SIGNED.signature], { searchTransactionHistory: true })
      expect(await stateOf(name, 'a')).toBe(state)
    })

    it('never fails a signed deposit from an unchanged balance alone, so indexer lag cannot cause a second deposit', async () => {
      const journal = await lost(freshName(), deposit('a'), SIGNED)
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 12 * LATER)
      expect(await journal.settle('a', { railBalance: claim.railBalance, owner: chain(SIGNED.lastValidBlockHeight) })).toBe('unknown')
    })

    it('fails a deposit that never got signed only after the wallet had time to answer', async () => {
      const name = freshName()
      const journal = await lost(name, deposit('a'))
      const owner = chain(0)
      expect(await journal.settle('a', { railBalance: 0n, owner })).toBe('unknown')
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + LATER)
      expect(await journal.settle('a', { railBalance: 0n, owner })).toBe('failed')
      expect(owner.getSignatureStatuses).not.toHaveBeenCalled()
    })
  })

  it('keeps exact bigint amounts across a reload', async () => {
    const name = freshName()
    await (await openJournal(name)).add([planned('a', 123_456_789_012_345n)])
    const [op] = await (await openJournal(name)).resume()
    expect(op?.action).toEqual({ kind: 'withdraw', amount: 123_456_789_012_345n })
  })

  it('clear leaves nothing behind for the next load', async () => {
    const name = freshName()
    const journal = await openJournal(name)
    await journal.add([planned('a'), planned('b')])
    await journal.clear()
    expect(await (await openJournal(name)).resume()).toEqual([])
  })
})
