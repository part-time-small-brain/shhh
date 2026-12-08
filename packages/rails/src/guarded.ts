import { assertUnlinked, grossFor, type RailTerms, walletLinks } from '@shhh/core'
import type { Address, Transaction } from '@solana/kit'
import type { Connection, VersionedMessage, VersionedTransaction } from '@solana/web3.js'
import type { RailTables } from './meta.ts'
import { RailError, type RailOptions, type RailOwner } from './rail.ts'

const INDEXING_MS = 60_000
const WALLET_PROGRAMS = ['ComputeBudget111111111111111111111111111111', 'L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95']

type Guard = { connection: Connection; linked: readonly Address[]; tables: RailTables }

export async function openChecks(owner: Address, { keepOut }: RailOptions) {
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

export async function signGuarded(owner: RailOwner, transaction: VersionedTransaction, guard: Guard): Promise<VersionedTransaction> {
  const checked = await beforeSending(() => guarded(transaction.message, guard))
  const signed = await beforeSending(() => owner.signTransaction(transaction))
  if (checked !== (await beforeSending(() => guarded(signed.message, guard)))) throw new RailError('failed', 'the wallet changed the deposit while signing')
  return signed
}

async function guarded(message: VersionedMessage, guard: Guard) {
  const tables = await lookupTables(guard.connection, message, guard)
  assertUnlinked(wire(message.serialize()), guard.linked, tables)
  return withoutWalletEdits(message, tables)
}

function withoutWalletEdits(message: VersionedMessage, tables: Record<Address, Address[]>) {
  const loaded = (pick: 'writableIndexes' | 'readonlyIndexes') =>
    message.addressTableLookups.flatMap((lookup) => lookup[pick].map((i) => tables[lookup.accountKey.toBase58() as Address]![i]))
  const keys = [...message.staticAccountKeys.map((key) => key.toBase58()), ...loaded('writableIndexes'), ...loaded('readonlyIndexes')]
  const account = (i: number) => `${keys[i]}${message.isAccountSigner(i) ? 's' : ''}${message.isAccountWritable(i) ? 'w' : ''}`
  const instructions = message.compiledInstructions
    .filter(({ programIdIndex }) => !WALLET_PROGRAMS.includes(keys[programIdIndex]!))
    .map(({ programIdIndex, accountKeyIndexes, data }) => [keys[programIdIndex], ...accountKeyIndexes.map(account), data.join(',')].join(' '))
  return [account(0), message.recentBlockhash, message.header.numRequiredSignatures, ...instructions].join('\n')
}

export async function beforeSending<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call()
  } catch (error) {
    throw error instanceof RailError ? error : new RailError('failed', messageOf(error))
  }
}

export const messageOf = (error: unknown) => String((error as { message?: unknown } | null)?.message || (typeof error === 'string' ? error : 'no reason given'))

function wire(messageBytes: Uint8Array): Transaction {
  return { messageBytes, signatures: {} } as unknown as Transaction
}

async function lookupTables(connection: Connection, message: VersionedMessage, { linked, tables: allowed }: Guard) {
  const entries = await Promise.all(
    message.addressTableLookups.map(async ({ accountKey }) => {
      const table = accountKey.toBase58() as Address
      const listed = allowed.lookupTables.includes(table)
      if (linked.includes(table) || (!listed && !allowed.lookupTableAuthority)) throw new RailError('failed', `the deposit loads lookup table ${table}, not the rail's`)
      const { value } = await connection.getAddressLookupTable(accountKey)
      if (!value) throw new RailError('failed', `lookup table ${table} not found`)
      if (!listed && value.state.authority?.toBase58() !== allowed.lookupTableAuthority) throw new RailError('failed', `the deposit loads lookup table ${table}, not the rail's`)
      return [table, value.state.addresses.map((a) => a.toBase58())]
    }),
  )
  return Object.fromEntries(entries) as Record<Address, Address[]>
}
