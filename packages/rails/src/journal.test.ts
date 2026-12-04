import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type Op, openJournal } from './journal.ts'
import { RailError } from './rail.ts'

let dbCount = 0
const freshName = () => `journal-${dbCount++}`
const planned = (id: string, amount = 400_000_000n): Op => ({ id, atMs: 0, action: { kind: 'withdraw', amount }, state: 'planned' })
const GROSS = 401_809_149n
const claim = { railBalance: 1_000_000_000n, delta: -GROSS }
const opOf = async (name: string, id: string) => (await (await openJournal(name)).resume()).find((op) => op.id === id)
const stateOf = async (name: string, id: string) => (await opOf(name, id))?.state
const lost = async (name: string) => {
  const journal = await openJournal(name)
  await journal.add([planned('a')])
  await journal.run('a', claim, async () => {
    throw new RailError('unknown', 'may have landed')
  }).catch(() => {})
  return openJournal(name)
}

describe('journal', () => {
  afterEach(() => vi.restoreAllMocks())

  it('a reload while a withdrawal is in flight marks it unknown and never sends it again', async () => {
    const name = freshName()
    const tab = await openJournal(name)
    await tab.add([planned('a')])
    let sends = 0
    let sending!: () => void
    const started = new Promise<void>((resolve) => (sending = resolve))
    void tab.run('a', claim, () => {
      sends++
      sending()
      return new Promise(() => {})
    })
    await started

    const reloaded = await openJournal(name)
    expect((await reloaded.resume()).find((op) => op.id === 'a')).toMatchObject({ state: 'unknown', claim })
    await expect(reloaded.run('a', claim, async () => sends++)).rejects.toThrow('not planned')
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

  it('refuses to add an op whose id already exists and keeps the original', async () => {
    const name = freshName()
    const journal = await openJournal(name)
    await journal.add([planned('a')])
    await journal.run('a', claim, async () => {})
    await expect(journal.add([planned('b'), planned('a', 1n)])).rejects.toMatchObject({ name: 'ConstraintError' })
    expect(await (await openJournal(name)).resume()).toMatchObject([{ id: 'a', state: 'done', action: { amount: 400_000_000n } }])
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

  describe('settle', () => {
    it('marks an unknown op done when the rail balance moved by exactly its delta, with doneAt', async () => {
      const name = freshName()
      const journal = await lost(name)
      vi.spyOn(Date, 'now').mockReturnValue(1_765_000_000_000)
      expect(await journal.settle('a', claim.railBalance - GROSS)).toBe('done')
      vi.restoreAllMocks()
      expect(await opOf(name, 'a')).toMatchObject({ state: 'done', doneAt: 1_765_000_000_000 })
      await expect(journal.settle('a', claim.railBalance)).rejects.toThrow('not unknown')
    })

    it('marks an unchanged balance failed only once the tx can no longer land', async () => {
      const name = freshName()
      const journal = await lost(name)
      expect(await journal.settle('a', claim.railBalance)).toBe('unknown')
      expect(await stateOf(name, 'a')).toBe('unknown')
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5 * 60_000)
      expect(await journal.settle('a', claim.railBalance)).toBe('failed')
      expect(await stateOf(name, 'a')).toBe('failed')
    })

    it.each([
      ['an off-by-one balance', claim.railBalance - GROSS + 1n],
      ['the inputs spent but the change not yet indexed', claim.railBalance - 1_000_000_000n],
      ['a balance that moved the wrong way', claim.railBalance + GROSS],
    ])('leaves the op unknown for %s', async (_, now) => {
      const name = freshName()
      const journal = await lost(name)
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60 * 60_000)
      expect(await journal.settle('a', now)).toBe('unknown')
      expect(await stateOf(name, 'a')).toBe('unknown')
    })

    it('refuses to settle an op that was never sent', async () => {
      const journal = await openJournal(freshName())
      await journal.add([planned('a')])
      await expect(journal.settle('a', claim.railBalance)).rejects.toThrow('not unknown')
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
