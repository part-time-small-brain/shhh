import { getBase16Decoder } from '@solana/kit'
import type { Connection, SignatureStatus } from '@solana/web3.js'
import type { RailId } from './meta.ts'
import { RailError, type Signed } from './rail.ts'

type OpState = 'planned' | 'submitting' | 'done' | 'refused' | 'failed' | 'unknown'

type OpAction =
  | { kind: 'deposit'; amount: bigint; plan: string; rail: RailId; ownerHash: string; toHash?: string }
  | { kind: 'withdraw'; amount: bigint }

interface Claim {
  railBalance: bigint
  delta: bigint
  at: number
  signed?: Signed
  tx?: string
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

type Statuses = Pick<Connection, 'getSignatureStatuses'>

export interface Journal {
  add(ops: Op[]): Promise<void>
  resume(): Promise<Op[]>
  run(
    id: string,
    expected: { railBalance: bigint; delta: bigint },
    send: (onSigned: (signed: Signed) => Promise<void>, firstTry: boolean) => Promise<unknown>,
  ): Promise<void>
  settle(
    id: string,
    now: { owner: Statuses & Pick<Connection, 'getBlockHeight'> } | { railBalance: bigint; recipient: Statuses },
  ): Promise<OpState>
  remove(ids: readonly string[]): Promise<void>
  close(): Promise<void>
}

const STORE = 'ops'
const SETTLE_AFTER_MS = 5 * 60_000

export async function openJournal(name: string): Promise<Journal> {
  const release = await lock(name)
  const opening = indexedDB.open(name, 1)
  opening.onupgradeneeded = () => opening.result.createObjectStore(STORE, { keyPath: 'id' })
  const db = await request(opening).catch(async (error) => {
    await release()
    throw error
  })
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
      const claim: Claim = { railBalance, delta, at: Date.now() }
      ops.put({ ...op, state: 'submitting', claim })
      await committed(ops.transaction)
      try {
        await send(async (signed) => {
          claim.signed = signed
          await update(id, { claim })
        }, op.state === 'planned')
      } catch (error) {
        if (error instanceof RailError && error.tx) claim.tx = error.tx
        await update(id, { state: error instanceof RailError ? error.outcome : 'unknown', claim })
        throw error
      }
      await finish(id, 'done')
    },

    async settle(id, now) {
      const op = (await request(store().get(id))) as Op | undefined
      if (op?.state !== 'unknown' || !op.claim) throw new Error(`op ${id} is ${op?.state ?? 'missing'}, not unknown`)
      const { railBalance, delta, at, signed, tx } = op.claim
      if (op.action.kind === 'deposit') {
        if (!('owner' in now)) throw new Error(`op ${id} is a deposit: settle it on the owner's RPC`)
        if (!signed) return finish(id, Date.now() - at >= SETTLE_AFTER_MS ? 'failed' : 'unknown')
        const height = await now.owner.getBlockHeight('finalized')
        const status = await statusOf(now.owner, signed.signature)
        if (landed(status)) return finish(id, status.err ? 'failed' : 'done')
        return finish(id, !status && height > signed.lastValidBlockHeight ? 'failed' : 'unknown')
      }
      if (!('recipient' in now)) throw new Error(`op ${id} is a withdrawal: settle it on the recipient's RPC`)
      const status = tx ? await statusOf(now.recipient, tx) : null
      if (landed(status)) return finish(id, status.err ? 'failed' : 'done')
      const spent = railBalance - now.railBalance
      const fee = -delta - op.action.amount
      // the rail's fee can move between planning and sending; an empty reading may be a lagging index, so it must match exactly
      if (spent === -delta || (now.railBalance > 0n && spent >= op.action.amount && spent <= -delta + fee)) {
        await update(id, { claim: { ...op.claim, delta: -spent } })
        return finish(id, 'done')
      }
      return finish(id, now.railBalance === railBalance && Date.now() - at >= SETTLE_AFTER_MS ? 'failed' : 'unknown')
    },

    async remove(ids) {
      const ops = store()
      for (const id of ids) ops.delete(id)
      await committed(ops.transaction)
    },

    async close() {
      db.close()
      await release()
    },
  }
}

export async function planHash(plan: string, account: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${plan}:${account}`))
  return getBase16Decoder().decode(new Uint8Array(digest))
}

export async function assertRecipient(plan: readonly Op[], to: string): Promise<void> {
  const deposit = plan.find((op) => op.action.kind === 'deposit')?.action
  if (deposit?.kind !== 'deposit' || !deposit.toHash) throw new Error('this plan has no recorded recipient: it cannot pay out from here')
  if (deposit.toHash !== (await planHash(deposit.plan, to))) {
    throw new Error('this plan pays another recipient: enter the account it started paying')
  }
}

async function statusOf(chain: Statuses, signature: string) {
  const {
    value: [status],
  } = await chain.getSignatureStatuses([signature], { searchTransactionHistory: true })
  return status ?? null
}

function landed(status: SignatureStatus | null): status is SignatureStatus {
  return status?.confirmationStatus === 'confirmed' || status?.confirmationStatus === 'finalized'
}

function lock(name: string): Promise<() => Promise<void>> {
  return new Promise((resolve, reject) => {
    const held = navigator.locks.request(`journal:${name}`, { ifAvailable: true }, (lock) => {
      if (!lock) throw new Error(`journal ${name} is open in another tab`)
      return new Promise<void>((release) =>
        resolve(async () => {
          release()
          await held
        }),
      )
    })
    held.catch(reject)
  })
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
