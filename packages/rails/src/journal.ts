import { RailError } from './rail.ts'

export type OpState = 'planned' | 'submitting' | 'done' | 'refused' | 'failed' | 'unknown'

export type OpAction = { kind: 'deposit'; amount: bigint } | { kind: 'withdraw'; amount: bigint; gross: bigint }

export interface Op {
  id: string
  // ms after the rail deposit lands
  atMs: number
  action: OpAction
  state: OpState
}

export interface Journal {
  add(ops: Op[]): Promise<void>
  resume(): Promise<Op[]>
  run(id: string, send: () => Promise<unknown>): Promise<void>
  clear(): Promise<void>
}

const STORE = 'ops'

export async function openJournal(name: string): Promise<Journal> {
  const opening = indexedDB.open(name, 1)
  opening.onupgradeneeded = () => opening.result.createObjectStore(STORE, { keyPath: 'id' })
  const db = await request(opening)
  const store = () => db.transaction(STORE, 'readwrite', { durability: 'strict' }).objectStore(STORE)

  async function setState(id: string, state: OpState) {
    const ops = store()
    const op = (await request(ops.get(id))) as Op
    await request(ops.put({ ...op, state }))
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

    async run(id, send) {
      const ops = store()
      const op = (await request(ops.get(id))) as Op | undefined
      if (op?.state !== 'planned') throw new Error(`op ${id} is ${op?.state ?? 'missing'}, not planned`)
      ops.put({ ...op, state: 'submitting' })
      await committed(ops.transaction)
      try {
        await send()
      } catch (error) {
        await setState(id, error instanceof RailError ? error.outcome : 'unknown')
        throw error
      }
      await setState(id, 'done')
    },

    async clear() {
      await request(store().clear())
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
    transaction.onerror = () => reject(transaction.error)
    transaction.onabort = () => reject(transaction.error)
  })
}
