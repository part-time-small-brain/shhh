import type { Connection } from '@solana/web3.js'
import { RailError, type Signed } from './rail.ts'

type OpState = 'planned' | 'submitting' | 'done' | 'refused' | 'failed' | 'unknown'

type OpAction = { kind: 'deposit'; amount: bigint; plan: string } | { kind: 'withdraw'; amount: bigint }

interface Claim {
  railBalance: bigint
  delta: bigint
  at: number
  signed?: Signed
}

export interface Op {
  id: string
  // ms after the rail deposit lands
  atMs: number
  action: OpAction
  state: OpState
  claim?: Claim
  doneAt?: number
}

export interface Journal {
  add(ops: Op[]): Promise<void>
  resume(): Promise<Op[]>
  run(
    id: string,
    expected: { railBalance: bigint; delta: bigint },
    send: (onSigned: (signed: Signed) => Promise<void>) => Promise<unknown>,
  ): Promise<void>
  settle(id: string, now: { railBalance: bigint; owner: Pick<Connection, 'getBlockHeight' | 'getSignatureStatuses'> }): Promise<OpState>
  clear(): Promise<void>
}

const STORE = 'ops'
const SETTLE_AFTER_MS = 5 * 60_000

export async function openJournal(name: string): Promise<Journal> {
  const opening = indexedDB.open(name, 1)
  opening.onupgradeneeded = () => opening.result.createObjectStore(STORE, { keyPath: 'id' })
  const db = await request(opening)
  const store = () => db.transaction(STORE, 'readwrite', { durability: 'strict' }).objectStore(STORE)

  async function update(id: string, changes: Partial<Op>) {
    const ops = store()
    const op = (await request(ops.get(id))) as Op | undefined
    if (!op) return
    ops.put({ ...op, ...changes })
    await committed(ops.transaction)
  }

  async function finish(id: string, state: OpState) {
    await update(id, state === 'done' ? { state, doneAt: Date.now() } : { state })
    return state
  }

  return {
    async add(ops) {
      const target = store()
      for (const op of ops) target.add(op)
      await committed(target.transaction)
    },

    async resume() {
      const ops = store()
      const list = (await request(ops.getAll())) as Op[]
      const resumed = list.map((op) => (op.state === 'submitting' ? { ...op, state: 'unknown' as const } : op))
      for (const op of resumed) ops.put(op)
      await committed(ops.transaction)
      return resumed
    },

    async run(id, { railBalance, delta }, send) {
      const ops = store()
      const list = (await request(ops.getAll())) as Op[]
      const open = list.find((op) => op.state === 'unknown' || op.state === 'submitting')
      if (open) throw new Error(`op ${open.id} is ${open.state}; settle it before running another`)
      const op = list.find((op) => op.id === id)
      if (op?.state !== 'planned' && op?.state !== 'failed') throw new Error(`op ${id} is ${op?.state ?? 'missing'}, not planned or failed`)
      const claim = { railBalance, delta, at: Date.now() }
      ops.put({ ...op, state: 'submitting', claim })
      await committed(ops.transaction)
      try {
        await send((signed) => update(id, { claim: { ...claim, signed } }))
      } catch (error) {
        await finish(id, error instanceof RailError ? error.outcome : 'unknown')
        throw error
      }
      await finish(id, 'done')
    },

    async settle(id, { railBalance: now, owner }) {
      const op = (await request(store().get(id))) as Op | undefined
      if (op?.state !== 'unknown' || !op.claim) throw new Error(`op ${id} is ${op?.state ?? 'missing'}, not unknown`)
      const { railBalance, delta, at, signed } = op.claim
      if (op.action.kind === 'deposit') {
        if (!signed) return finish(id, Date.now() - at >= SETTLE_AFTER_MS ? 'failed' : 'unknown')
        const height = await owner.getBlockHeight('finalized')
        const {
          value: [status],
        } = await owner.getSignatureStatuses([signed.signature], { searchTransactionHistory: true })
        if (status?.confirmationStatus === 'confirmed' || status?.confirmationStatus === 'finalized') return finish(id, status.err ? 'failed' : 'done')
        return finish(id, !status && height > signed.lastValidBlockHeight ? 'failed' : 'unknown')
      }
      if (now === railBalance + delta) return finish(id, 'done')
      return finish(id, now === railBalance && Date.now() - at >= SETTLE_AFTER_MS ? 'failed' : 'unknown')
    },

    async clear() {
      const ops = store()
      ops.clear()
      await committed(ops.transaction)
    },
  }
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

function committed(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onabort = () => reject(transaction.error)
  })
}
