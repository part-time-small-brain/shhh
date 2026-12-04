import { RailError } from './rail.ts'

type OpState = 'planned' | 'submitting' | 'done' | 'refused' | 'failed' | 'unknown'

type OpAction = { kind: 'deposit'; amount: bigint } | { kind: 'withdraw'; amount: bigint }

export interface Op {
  id: string
  // ms after the rail deposit lands
  atMs: number
  action: OpAction
  state: OpState
  claim?: { railBalance: bigint; delta: bigint; at: number }
  doneAt?: number
}

export interface Journal {
  add(ops: Op[]): Promise<void>
  resume(): Promise<Op[]>
  run(id: string, expected: { railBalance: bigint; delta: bigint }, send: () => Promise<unknown>): Promise<void>
  settle(id: string, railBalanceNow: bigint): Promise<OpState>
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
    const op = (await request(ops.get(id))) as Op
    await request(ops.put({ ...op, ...changes }))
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
      const op = (await request(ops.get(id))) as Op | undefined
      if (op?.state !== 'planned') throw new Error(`op ${id} is ${op?.state ?? 'missing'}, not planned`)
      ops.put({ ...op, state: 'submitting', claim: { railBalance, delta, at: Date.now() } })
      await committed(ops.transaction)
      try {
        await send()
      } catch (error) {
        await update(id, { state: error instanceof RailError ? error.outcome : 'unknown' })
        throw error
      }
      await update(id, { state: 'done', doneAt: Date.now() })
    },

    async settle(id, railBalanceNow) {
      const op = (await request(store().get(id))) as Op | undefined
      if (op?.state !== 'unknown' || !op.claim) throw new Error(`op ${id} is ${op?.state ?? 'missing'}, not unknown`)
      const { railBalance, delta, at } = op.claim
      if (railBalanceNow === railBalance + delta) {
        await update(id, { state: 'done', doneAt: Date.now() })
        return 'done'
      }
      if (railBalanceNow === railBalance && Date.now() - at >= SETTLE_AFTER_MS) {
        await update(id, { state: 'failed' })
        return 'failed'
      }
      return 'unknown'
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
