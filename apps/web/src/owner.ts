import { sanctionsRefusal } from '@nameless/core'
import type { Address, GetSignaturesForAddressApi, GetTransactionApi, Rpc } from '@solana/kit'

const PAGE = 1000
const MAX_PAGES = 10

export async function earliestFunder(rpc: Rpc<GetSignaturesForAddressApi & GetTransactionApi>, main: Address): Promise<Address | undefined> {
  let oldest: Awaited<ReturnType<ReturnType<typeof rpc.getSignaturesForAddress>['send']>>[number] | undefined
  for (let page = 1; ; page++) {
    const signatures = await rpc.getSignaturesForAddress(main, oldest ? { limit: PAGE, before: oldest.signature } : { limit: PAGE }).send()
    oldest = signatures.at(-1) ?? oldest
    if (signatures.length < PAGE) break
    if (page === MAX_PAGES) throw new Error(`${main} has more than ${PAGE * MAX_PAGES} transactions, too many to find who funded it`)
  }
  if (!oldest) return undefined
  const transaction = await rpc.getTransaction(oldest.signature, { encoding: 'json', maxSupportedTransactionVersion: 1 }).send()
  if (!transaction) throw new Error(`the RPC has no transaction ${oldest.signature}`)
  const payer = transaction.transaction.message.accountKeys[0]
  return payer !== main ? payer : undefined
}

export async function checkConnect(
  rpc: Rpc<GetSignaturesForAddressApi & GetTransactionApi>,
  wallet: { address: Address; accounts: readonly Address[] },
): Promise<Address | undefined> {
  const own = sanctionsRefusal([wallet.address, ...wallet.accounts])
  if (own) throw new Error(`${own}, so nameless will not continue.`)
  const funder = await earliestFunder(rpc, wallet.address).catch(() => {
    throw new Error("Couldn't look up who funded your wallet, so the sanctions check can't finish. Try again.")
  })
  const refusal = sanctionsRefusal([funder])
  if (refusal) throw new Error(`${refusal}, so nameless will not continue.`)
  return funder
}
