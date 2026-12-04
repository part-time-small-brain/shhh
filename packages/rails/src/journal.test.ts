import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { type Op, openJournal } from './journal.ts'
import { RailError } from './rail.ts'

let dbCount = 0
const freshName = () => `journal-${dbCount++}`
const planned = (id: string, amount = 400_000_000n): Op => ({ id, atMs: 0, action: { kind: 'withdraw', amount, gross: amount + 1_809_149n }, state: 'planned' })
const stateOf = async (name: string, id: string) => (await (await openJournal(name)).resume()).find((op) => op.id === id)?.state

describe('journal', () => {
  it('a reload while a withdrawal is in flight marks it unknown and never sends it again', async () => {
    const name = freshName()
    const tab = await openJournal(name)
    await tab.add([planned('a')])
    let sends = 0
    let sending!: () => void
    const started = new Promise<void>((resolve) => (sending = resolve))
    void tab.run('a', () => {
      sends++
      sending()
      return new Promise(() => {})
    })
    await started

    const reloaded = await openJournal(name)
    expect((await reloaded.resume()).find((op) => op.id === 'a')?.state).toBe('unknown')
    await expect(reloaded.run('a', async () => sends++)).rejects.toThrow('not planned')
    expect(sends).toBe(1)
  })

  it('sends once when the same op is run twice, in sequence or at the same time', async () => {
    const journal = await openJournal(freshName())
    await journal.add([planned('a'), planned('b')])
    let sends = 0
    const send = async () => void sends++

    await journal.run('a', send)
    await expect(journal.run('a', send)).rejects.toThrow('is done')
    const racing = await Promise.allSettled([journal.run('b', send), journal.run('b', send)])
    expect(racing.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(sends).toBe(2)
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
      journal.run('a', async () => {
        throw error
      }),
    ).rejects.toBe(error)
    expect(await stateOf(name, 'a')).toBe(state)
  })

  it('keeps exact bigint amounts across a reload', async () => {
    const name = freshName()
    await (await openJournal(name)).add([planned('a', 123_456_789_012_345n)])
    const [op] = await (await openJournal(name)).resume()
    expect(op?.action).toEqual({ kind: 'withdraw', amount: 123_456_789_012_345n, gross: 123_456_790_821_494n })
  })

  it('clear leaves nothing behind for the next load', async () => {
    const name = freshName()
    const journal = await openJournal(name)
    await journal.add([planned('a'), planned('b')])
    await journal.clear()
    expect(await (await openJournal(name)).resume()).toEqual([])
  })
})
