import { type Address, createSolanaRpc } from '@solana/kit'
import { OWNER_RPC_URL } from './config.ts'

const ownerRpc = createSolanaRpc(OWNER_RPC_URL)

export async function earliestFunder(main: Address): Promise<Address | undefined> {
  const signatures = await ownerRpc.getSignaturesForAddress(main, { limit: 1000 }).send()
  const oldest = signatures.at(-1)
  if (!oldest) return undefined
  const transaction = await ownerRpc
    .getTransaction(oldest.signature, { encoding: 'json', maxSupportedTransactionVersion: 0 })
    .send()
  const payer = transaction?.transaction.message.accountKeys[0]
  return payer && payer !== main ? payer : undefined
}
