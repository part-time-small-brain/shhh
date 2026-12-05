import type { Address, GetSignaturesForAddressApi, GetTransactionApi, Rpc } from '@solana/kit'

export type Funder = { found: Address | undefined } | { error: string }

export async function earliestFunder(rpc: Rpc<GetSignaturesForAddressApi & GetTransactionApi>, main: Address): Promise<Address | undefined> {
  const signatures = await rpc.getSignaturesForAddress(main, { limit: 1000 }).send()
  const oldest = signatures.at(-1)
  if (!oldest) return undefined
  const transaction = await rpc.getTransaction(oldest.signature, { encoding: 'json', maxSupportedTransactionVersion: 0 }).send()
  if (!transaction) throw new Error(`the owner RPC has no transaction ${oldest.signature}`)
  const payer = transaction.transaction.message.accountKeys[0]
  return payer !== main ? payer : undefined
}
