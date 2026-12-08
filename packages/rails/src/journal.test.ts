import 'fake-indexeddb/auto'
import type { Connection, SignatureStatus } from '@solana/web3.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { assertRecipient, type Journal, type Op, openJournal, planHash } from './journal.ts'
import { RailError } from './rail.ts'

let dbCount = 0
const freshName = () => `journal-${dbCount++}`
const planned = (id: string, amount = 400_000_000n): Op => ({ id, atMs: 0, action: { kind: 'withdraw', amount }, state: 'planned' })
const deposit = (id: string): Op => ({ id, atMs: 0, action: { kind: 'deposit', amount: 500_000_000n, plan: 'plan-1', rail: 'privacy-cash', ownerHash: 'f00d' }, state: 'planned' })
const GROSS = 401_809_149n
const claim = { railBalance: 1_000_000_000n, delta: -GROSS }
const SIGNED = { signature: '5'.repeat(88), lastValidBlockHeight: 1_000 }
const LATER = 5 * 60_000
const reload = async (journal: Journal, name: string) => {
  await journal.close()
  return openJournal(name)
}
const opOf = async (journal: Journal, id: string) => (await journal.resume()).find((op) => op.id === id)
const stateOf = async (journal: Journal, id: string) => (await opOf(journal, id))?.state

function chain(height: number, status: Partial<SignatureStatus> | null = null) {
  const rpc = {
    getBlockHeight: vi.fn(async () => height),
    getSignatureStatuses: vi.fn(async () => ({ context: { slot: 0 }, value: [status as SignatureStatus | null] })),
  }
  return rpc as typeof rpc & Pick<Connection, 'getBlockHeight' | 'getSignatureStatuses'>
}

async function lost(name: string, op = planned('a'), signed?: typeof SIGNED, tx?: string) {
  const journal = await openJournal(name)
  await journal.add([op])
  await journal
    .run(op.id, claim, async (onSigned) => {
      if (signed) await onSigned(signed)
      throw new RailError('unknown', 'may have landed', tx)
    })
    .catch(() => {})
  return reload(journal, name)
}

describe('journal', () => {
  afterEach(() => vi.restoreAllMocks())

  it('refuses to open while another tab holds the journal, and opens once it closes', async () => {
    const name = freshName()
    const tab = await openJournal(name)
    await expect(openJournal(name)).rejects.toThrow('open in another tab')
    await tab.close()
    await expect(openJournal(name)).resolves.toBeDefined()
  })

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

    const reloaded = await reload(tab, name)
    expect(await opOf(reloaded, 'a')).toMatchObject({ state: 'unknown', claim: { ...claim, signed: SIGNED } })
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
    const reloaded = await reload(tab, name)
    await reloaded.resume()
    await expect(reloaded.run('b', claim, async () => sends++)).rejects.toThrow('op a is unknown')
    expect(sends).toBe(1)
  })

  it('calls only the first run of an op a first try, even after a reload and a retry that failed before signing', async () => {
    const name = freshName()
    let journal = await openJournal(name)
    await journal.add([deposit('a')])
    const tries: boolean[] = []
    await journal
      .run('a', claim, async (onSigned, firstTry) => {
        tries.push(firstTry)
        await onSigned(SIGNED)
        throw new RailError('failed', 'failed on-chain')
      })
      .catch(() => {})
    journal = await reload(journal, name)
    const unsigned = async (_: unknown, firstTry: boolean) => {
      tries.push(firstTry)
      throw new RailError('failed', 'rpc down')
    }
    await journal.run('a', claim, unsigned).catch(() => {})
    await journal.run('a', claim, unsigned).catch(() => {})
    expect(tries).toEqual([true, false, false])
  })

  it('retries a failed op but never a refused one', async () => {
    const journal = await openJournal(freshName())
    await journal.add([planned('a'), planned('b')])
    const failing = (outcome: 'failed' | 'refused') => async () => {
      throw new RailError(outcome, outcome)
    }
    await journal.run('a', claim, failing('failed')).catch(() => {})
    await journal.run('b', claim, failing('refused')).catch(() => {})
    await journal.run('a', claim, async () => {})
    expect(await stateOf(journal, 'a')).toBe('done')
    await expect(journal.run('b', claim, async () => {})).rejects.toThrow('is refused')
  })

  it('refuses to add an op whose id already exists and keeps the original', async () => {
    const name = freshName()
    const journal = await openJournal(name)
    await journal.add([planned('a')])
    await journal.run('a', claim, async () => {})
    await expect(journal.add([planned('b'), planned('a', 1n)])).rejects.toMatchObject({ name: 'ConstraintError' })
    expect(await (await reload(journal, name)).resume()).toMatchObject([{ id: 'a', state: 'done', action: { amount: 400_000_000n } }])
  })

  it('does not bring back an op removed while it was being sent', async () => {
    const name = freshName()
    const journal = await openJournal(name)
    await journal.add([deposit('a')])
    await journal.run('a', claim, async (onSigned) => {
      await journal.remove(['a'])
      await onSigned(SIGNED)
    })
    expect(await (await reload(journal, name)).resume()).toEqual([])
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
    expect(await stateOf(await reload(journal, name), 'a')).toBe(state)
  })

  it('records when an op was done so the schedule survives a reload', async () => {
    const name = freshName()
    const journal = await openJournal(name)
    await journal.add([planned('a')])
    vi.spyOn(Date, 'now').mockReturnValue(1_765_000_000_000)
    await journal.run('a', claim, async () => {})
    vi.restoreAllMocks()
    expect(await opOf(await reload(journal, name), 'a')).toMatchObject({ state: 'done', doneAt: 1_765_000_000_000 })
  })

  describe('settle a withdrawal', () => {
    const recipient = chain(0)

    it('marks it done when the rail balance moved by exactly its delta, with doneAt', async () => {
      const name = freshName()
      const journal = await lost(name)
      vi.spyOn(Date, 'now').mockReturnValue(1_765_000_000_000)
      expect(await journal.settle('a', { railBalance: claim.railBalance - GROSS, recipient })).toBe('done')
      vi.restoreAllMocks()
      expect(await opOf(await reload(journal, name), 'a')).toMatchObject({ state: 'done', doneAt: 1_765_000_000_000 })
    })

    it('marks it done when the rail fee moved after planning, and records what really left', async () => {
      const journal = await lost(freshName())
      expect(await journal.settle('a', { railBalance: claim.railBalance - GROSS + 1n, recipient })).toBe('done')
      expect((await opOf(journal, 'a'))?.claim?.delta).toBe(1n - GROSS)
    })

    it('never takes an empty reading for a payment whose fee moved, since the rail may just not show the funds', async () => {
      const name = freshName()
      const journal = await openJournal(name)
      await journal.add([planned('a')])
      const { amount } = planned('a').action
      const held = { railBalance: amount + 10n, delta: -(amount + 8n) }
      await journal.run('a', held, async () => Promise.reject(new Error('lost'))).catch(() => {})
      expect(await journal.settle('a', { railBalance: 0n, recipient })).toBe('unknown')
      expect(await journal.settle('a', { railBalance: 2n, recipient })).toBe('done')
    })

    it('marks an unchanged balance failed only once the tx can no longer land', async () => {
      const journal = await lost(freshName())
      expect(await journal.settle('a', { railBalance: claim.railBalance, recipient })).toBe('unknown')
      expect(await stateOf(journal, 'a')).toBe('unknown')
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + LATER)
      expect(await journal.settle('a', { railBalance: claim.railBalance, recipient })).toBe('failed')
      expect(await stateOf(journal, 'a')).toBe('failed')
      await expect(journal.settle('a', { railBalance: claim.railBalance, recipient })).rejects.toThrow('not unknown')
    })

    it.each([
      ['the inputs spent but the change not yet indexed', claim.railBalance - 1_000_000_000n],
      ['a balance that moved the wrong way', claim.railBalance + GROSS],
    ])('leaves it unknown for %s', async (_, railBalance) => {
      const journal = await lost(freshName())
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 12 * LATER)
      expect(await journal.settle('a', { railBalance, recipient })).toBe('unknown')
      expect(await stateOf(journal, 'a')).toBe('unknown')
    })

    it('resolves a withdrawal that landed with a different amount by its signature on the recipient RPC', async () => {
      const journal = await lost(freshName(), planned('a'), undefined, 'partial-sig')
      expect((await opOf(journal, 'a'))?.claim?.tx).toBe('partial-sig')
      const landed = chain(0, { confirmationStatus: 'confirmed', err: null })
      expect(await journal.settle('a', { railBalance: claim.railBalance - 7n, recipient: landed })).toBe('done')
      expect(landed.getSignatureStatuses).toHaveBeenCalledWith(['partial-sig'], { searchTransactionHistory: true })
    })

    it('falls back to the balance when its signature is not found', async () => {
      const journal = await lost(freshName(), planned('a'), undefined, 'lost-sig')
      expect(await journal.settle('a', { railBalance: claim.railBalance - GROSS, recipient: chain(0) })).toBe('done')
    })

    it('refuses to be settled on the owner RPC, and refuses an op that was never sent', async () => {
      const journal = await lost(freshName())
      await expect(journal.settle('a', { owner: chain(0) })).rejects.toThrow("recipient's RPC")
      await journal.add([planned('b')])
      await expect(journal.settle('b', { railBalance: claim.railBalance, recipient })).rejects.toThrow('not unknown')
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
      const journal = await lost(freshName(), deposit('a'), SIGNED)
      const owner = chain(height, status as Partial<SignatureStatus> | null)
      expect(await journal.settle('a', { owner })).toBe(state)
      expect(owner.getSignatureStatuses).toHaveBeenCalledWith([SIGNED.signature], { searchTransactionHistory: true })
      expect(await stateOf(journal, 'a')).toBe(state)
    })

    it('reads the block height before the signature status, so a tx landing between the reads is never called expired', async () => {
      const journal = await lost(freshName(), deposit('a'), SIGNED)
      const owner = chain(SIGNED.lastValidBlockHeight + 1)
      await journal.settle('a', { owner })
      expect(owner.getBlockHeight.mock.invocationCallOrder[0]!).toBeLessThan(owner.getSignatureStatuses.mock.invocationCallOrder[0]!)
      expect(owner.getBlockHeight).toHaveBeenCalledWith('finalized')
    })

    it('refuses to be settled from the rail balance on the recipient RPC', async () => {
      const journal = await lost(freshName(), deposit('a'), SIGNED)
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 12 * LATER)
      await expect(journal.settle('a', { railBalance: 0n, recipient: chain(0) })).rejects.toThrow("owner's RPC")
      expect(await stateOf(journal, 'a')).toBe('unknown')
    })

    it('fails a deposit that never got signed only after the wallet had time to answer', async () => {
      const journal = await lost(freshName(), deposit('a'))
      const owner = chain(0)
      expect(await journal.settle('a', { owner })).toBe('unknown')
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + LATER)
      expect(await journal.settle('a', { owner })).toBe('failed')
      expect(owner.getSignatureStatuses).not.toHaveBeenCalled()
    })
  })

  it('keeps exact bigint amounts across a reload', async () => {
    const name = freshName()
    const journal = await openJournal(name)
    await journal.add([planned('a', 123_456_789_012_345n)])
    const [op] = await (await reload(journal, name)).resume()
    expect(op?.action).toEqual({ kind: 'withdraw', amount: 123_456_789_012_345n })
  })

  it('removes only the named ops, for good, and keeps every other plan', async () => {
    const name = freshName()
    const journal = await openJournal(name)
    await journal.add([deposit('p1:deposit'), planned('p1:withdraw-0'), deposit('p2:deposit'), planned('p2:withdraw-0')])
    await journal.remove(['p1:deposit', 'p1:withdraw-0', 'p3:deposit'])
    expect((await (await reload(journal, name)).resume()).map((op) => op.id)).toEqual(['p2:deposit', 'p2:withdraw-0'])
  })
})

describe('assertRecipient', () => {
  const perps = 'CP3AjcHe7GKcnz3sfepqFDWByUiN8rWN6TC6GvUNT9Gp'
  const predictions = 'FVCaJBDHxoVU7ysyMBXERBbExxcvd4tVt5dyfJpUYyhN'
  const boundTo = async (to: string): Promise<Op[]> => {
    const op = deposit('plan-1:deposit')
    return [{ ...op, action: { ...op.action, toHash: await planHash('plan-1', to) } as Op['action'] }, planned('plan-1:withdraw-0')]
  }

  it('lets the plan pay out only to the alias recorded when it started, after a reload too', async () => {
    const name = freshName()
    const journal = await openJournal(name)
    await journal.add(await boundTo(predictions))
    const resumed = await (await reload(journal, name)).resume()
    await expect(assertRecipient(resumed, predictions)).resolves.toBeUndefined()
    await expect(assertRecipient(resumed, perps)).rejects.toThrow('pays another recipient')
  })

  it('refuses a plan with no recorded recipient rather than guessing one', async () => {
    await expect(assertRecipient([deposit('plan-1:deposit')], predictions)).rejects.toThrow('no recorded recipient')
    await expect(assertRecipient([planned('plan-1:withdraw-0')], predictions)).rejects.toThrow('no recorded recipient')
  })
})
