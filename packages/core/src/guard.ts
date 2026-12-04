import {
  address,
  type Address,
  getAddressEncoder,
  getCompiledTransactionMessageDecoder,
  getProgramDerivedAddress,
  type Transaction,
  type TransactionPartialSigner,
} from '@solana/kit'

const USDC_MINT = address('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')
const TOKEN_PROGRAM = address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')
const ASSOCIATED_TOKEN_PROGRAM = address('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')

export async function walletLinks(owner: Address): Promise<Address[]> {
  const { encode } = getAddressEncoder()
  const [usdcAccount] = await getProgramDerivedAddress({
    programAddress: ASSOCIATED_TOKEN_PROGRAM,
    seeds: [encode(owner), encode(TOKEN_PROGRAM), encode(USDC_MINT)],
  })
  return [owner, usdcAccount]
}

export function assertUnlinked(transaction: Transaction, linked: readonly Address[]): void {
  const message = getCompiledTransactionMessageDecoder().decode(transaction.messageBytes)
  if (message.version === 0 && message.addressTableLookups?.length) {
    throw new Error('lookup tables hide accounts from the guard')
  }
  const hit = message.staticAccounts.find((account) => linked.includes(account))
  if (hit) throw new Error(`transaction touches linked address ${hit}`)
}

export function guardSigner<T extends TransactionPartialSigner>(signer: T, linked: readonly Address[]): T {
  return {
    ...signer,
    async signTransactions(transactions, config) {
      for (const transaction of transactions) assertUnlinked(transaction, linked)
      return signer.signTransactions(transactions, config)
    },
  }
}
