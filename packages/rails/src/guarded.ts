import { assertUnlinked, grossFor, type RailTerms, sameBytes, sameProvider, walletLinks } from '@nameless/core'
import type { Address, Transaction } from '@solana/kit'
import type { Connection, VersionedTransaction } from '@solana/web3.js'
import type { RailTables } from './meta.ts'
import { RailError, type RailOptions, type RailOwner } from './rail.ts'

const INDEXING_MS = 60_000

export async function openChecks(owner: Address, { connections, keepOut }: RailOptions) {
  if (sameProvider(connections.owner.rpcEndpoint, connections.recipient.rpcEndpoint)) {
    throw new Error('the owner and recipient must use different RPC providers')
  }
  if (!keepOut.length) throw new Error('keepOut is empty: name the accounts the deposit must not touch')
  return { ownerLinks: await walletLinks(owner), linked: (await Promise.all(keepOut.map(walletLinks))).flat() }
}

export function refuseOwner(to: Address, ownerLinks: readonly Address[]) {
  if (ownerLinks.includes(to)) throw new RailError('failed', 'refusing to send rail funds back to the wallet that deposited them')
}

export async function grossTo(to: Address, amount: bigint, ownerLinks: readonly Address[], terms: () => Promise<RailTerms>) {
  refuseOwner(to, ownerLinks)
  const { fee } = await terms()
  return beforeSending(async () => grossFor(amount, fee))
}

export function serializer() {
  let queue: Promise<unknown> = Promise.resolve()
  return <T>(call: () => Promise<T>): Promise<T> => {
    const next = queue.then(call, call)
    queue = next.catch(() => {})
    return next
  }
}

export async function untilBalance(read: () => Promise<bigint>, expected: bigint, tx: string, pollMs: number) {
  const until = Date.now() + INDEXING_MS
  while (Date.now() < until) {
    if ((await read().catch(() => undefined)) === expected) return
    await new Promise((resolve) => setTimeout(resolve, pollMs))
  }
  throw new RailError('unknown', `the rail has not indexed ${tx} yet`, tx)
}

export async function signGuarded(
  owner: RailOwner,
  transaction: VersionedTransaction,
  guard: { connection: Connection; linked: readonly Address[]; tables: RailTables },
): Promise<VersionedTransaction> {
  const checked = transaction.message.serialize()
  await beforeSending(async () => assertUnlinked(wire(checked), guard.linked, await lookupTables(guard.connection, transaction, guard.tables)))
  const signed = await owner.signTransaction(transaction)
  if (!sameBytes(signed.message.serialize(), checked)) throw new RailError('failed', 'the wallet changed the deposit while signing')
  return signed
}

export async function beforeSending<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call()
  } catch (error) {
    throw error instanceof RailError ? error : new RailError('failed', messageOf(error))
  }
}

export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

function wire(messageBytes: Uint8Array): Transaction {
  return { messageBytes, signatures: {} } as unknown as Transaction
}

async function lookupTables(connection: Connection, transaction: VersionedTransaction, allowed: RailTables) {
  const entries = await Promise.all(
    transaction.message.addressTableLookups.map(async ({ accountKey }) => {
      const table = accountKey.toBase58()
      const { value } = await connection.getAddressLookupTable(accountKey)
      if (!value) throw new RailError('failed', `lookup table ${table} not found`)
      const ownedByRail = allowed.lookupTableAuthority !== undefined && value.state.authority?.toBase58() === allowed.lookupTableAuthority
      if (!allowed.lookupTables.includes(table as Address) && !ownedByRail) throw new RailError('failed', `the deposit loads lookup table ${table}, not the rail's`)
      return [table, value.state.addresses.map((a) => a.toBase58())]
    }),
  )
  return Object.fromEntries(entries) as Record<Address, Address[]>
}
