import { assertUnlinked } from '@nameless/core'
import type { Address, Transaction } from '@solana/kit'
import type { Connection, VersionedTransaction } from '@solana/web3.js'
import { RailError, type RailOwner } from './rail.ts'

export async function signGuarded(
  owner: RailOwner,
  transaction: VersionedTransaction,
  guard: { connection: Connection; linked: readonly Address[]; tables: readonly string[] },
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
    throw error instanceof RailError ? error : new RailError('failed', error instanceof Error ? error.message : String(error))
  }
}

function wire(messageBytes: Uint8Array): Transaction {
  return { messageBytes, signatures: {} } as unknown as Transaction
}

export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i])
}

async function lookupTables(connection: Connection, transaction: VersionedTransaction, allowed: readonly string[]) {
  const entries = await Promise.all(
    transaction.message.addressTableLookups.map(async ({ accountKey }) => {
      const table = accountKey.toBase58()
      if (!allowed.includes(table)) throw new RailError('failed', `the deposit loads lookup table ${table}, not the rail's`)
      const { value } = await connection.getAddressLookupTable(accountKey)
      if (!value) throw new RailError('failed', `lookup table ${table} not found`)
      return [table, value.state.addresses.map((a) => a.toBase58())]
    }),
  )
  return Object.fromEntries(entries) as Record<Address, Address[]>
}
