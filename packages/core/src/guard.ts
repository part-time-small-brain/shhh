import {
  address,
  type Address,
  getAddressEncoder,
  getCompiledTransactionMessageDecoder,
  getProgramDerivedAddress,
  type Transaction,
  type TransactionMessageBytes,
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
  const bytes = asText(transaction.messageBytes)
  const hit = linked.find((account) => bytes.includes(asText(getAddressEncoder().encode(account))))
  if (hit) throw new Error(`transaction touches linked address ${hit}`)
}

export function guardSigner(signer: TransactionPartialSigner, linked: readonly Address[]): TransactionPartialSigner {
  return {
    address: signer.address,
    async signTransactions(transactions, config) {
      const copies = transactions.map((transaction) =>
        Object.freeze({ ...transaction, messageBytes: copyBytes(transaction.messageBytes) }),
      )
      for (const copy of copies) assertUnlinked(copy, linked)
      return signer.signTransactions(copies, config)
    },
  }
}

function copyBytes(bytes: TransactionMessageBytes): TransactionMessageBytes {
  return new Uint8Array(bytes) as unknown as TransactionMessageBytes
}

function asText(bytes: ArrayLike<number>): string {
  return String.fromCharCode(...Array.from(bytes))
}
