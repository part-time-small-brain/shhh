import { sanctionsRefusal } from '@nameless/core'
import { ata, USDC_MINT } from '@nameless/sdk'
import type { Address, GetSignaturesForAddressApi, GetTransactionApi, Rpc, Signature } from '@solana/kit'

const PAGE = 1000
const MAX_PAGES = 10

type FunderRpc = Rpc<GetSignaturesForAddressApi & GetTransactionApi>

export async function earliestFunder(rpc: FunderRpc, account: Address): Promise<Address | undefined> {
  let oldest: Signature | undefined
  for (let page = 1; ; page++) {
    const signatures = await rpc.getSignaturesForAddress(account, { limit: PAGE, commitment: 'confirmed', ...(oldest && { before: oldest }) }).send()
    oldest = signatures.at(-1)?.signature ?? oldest
    if (signatures.length < PAGE) break
    if (page === MAX_PAGES) throw new Error(`${account} has at least ${PAGE * MAX_PAGES} transactions, too many to find who funded it`)
  }
  if (!oldest) return undefined
  const transaction = await rpc.getTransaction(oldest, { encoding: 'json', commitment: 'confirmed', maxSupportedTransactionVersion: 1 }).send()
  if (!transaction) throw new Error(`the RPC has no transaction ${oldest}`)
  const payer = transaction.transaction.message.accountKeys[0]
  return payer !== account ? payer : undefined
}

export async function destinationPayers(rpc: FunderRpc, wallet: Address): Promise<(Address | undefined)[]> {
  return Promise.all([earliestFunder(rpc, wallet), ata(wallet, USDC_MINT).then((account) => earliestFunder(rpc, account))])
}

export async function checkConnect(
  rpc: FunderRpc,
  wallet: { address: Address; accounts: readonly Address[] },
): Promise<Address | undefined> {
  const own = sanctionsRefusal([wallet.address, ...wallet.accounts])
  if (own) throw new Error(`${own}, so nameless will not continue.`)
  const funder = await earliestFunder(rpc, wallet.address).catch((error: unknown) => {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`Couldn't look up who funded your wallet (${reason}), so the sanctions check can't finish.${reason.endsWith('too many to find who funded it') ? '' : ' Try again.'}`)
  })
  const refusal = sanctionsRefusal([funder])
  if (refusal) throw new Error(`${refusal}, so nameless will not continue.`)
  return funder
}
