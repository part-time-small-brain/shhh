import { type Address, createSolanaRpc } from '@solana/kit'
import { OWNER_RPC_URL, SCREEN_URL, SERVER_URL } from './config.ts'

export const ownerRpc = createSolanaRpc(OWNER_RPC_URL)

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

export async function screenWallet(main: Address): Promise<string | undefined> {
  if (!SCREEN_URL) return 'Sanctions screening is not configured (VITE_SCREEN_URL), so nameless will not continue.'
  if (new URL(SCREEN_URL).host === new URL(SERVER_URL).host) {
    return 'Sanctions screening must run on its own server, apart from the sponsor that sees your private account.'
  }
  const response = await fetch(`${SCREEN_URL}/screen`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ address: main }),
  })
  if (response.status === 451) return 'nameless is not available in your region.'
  const { verdict } = (await response.json().catch(() => ({}))) as { verdict?: string }
  if (verdict === 'clear') return undefined
  if (verdict === 'blocked') return 'This wallet failed sanctions screening, so nameless will not help it deposit.'
  return 'Sanctions screening could not confirm this wallet right now. Try again later.'
}
