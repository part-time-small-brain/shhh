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

export const USDC_MINT = address('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')
export const TOKEN_PROGRAM = address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')
const CASH_MINT = address('CASHx9KJUStyftLFWGvEVf59SGeG9sh5FfcnZMVPCASH')
const TOKEN_2022_PROGRAM = address('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb')
const ASSOCIATED_TOKEN_PROGRAM = address('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')

export async function walletLinks(owner: Address): Promise<Address[]> {
  const { encode } = getAddressEncoder()
  const tokenAccount = async (program: Address, mint: Address) =>
    (await getProgramDerivedAddress({ programAddress: ASSOCIATED_TOKEN_PROGRAM, seeds: [encode(owner), encode(program), encode(mint)] }))[0]
  return [owner, await tokenAccount(TOKEN_PROGRAM, USDC_MINT), await tokenAccount(TOKEN_2022_PROGRAM, CASH_MINT)]
}

export function assertUnlinked(
  transaction: Transaction,
  linked: readonly Address[],
  lookupTables: Readonly<Record<Address, readonly Address[]>> = {},
): void {
  const message = getCompiledTransactionMessageDecoder().decode(transaction.messageBytes)
  const loaded = (message.version === 0 ? (message.addressTableLookups ?? []) : []).flatMap((lookup) => {
    const table = lookupTables[lookup.lookupTableAddress]
    if (!table) throw new Error(`lookup table ${lookup.lookupTableAddress} not resolved for the guard`)
    return [...lookup.writableIndexes, ...lookup.readonlyIndexes].map((i) => {
      const account = table[i]
      if (!account) throw new Error(`lookup table ${lookup.lookupTableAddress} has no index ${i}`)
      return account
    })
  })
  const bytes = asText(transaction.messageBytes)
  const hit = linked.find((account) => loaded.includes(account) || bytes.includes(asText(getAddressEncoder().encode(account))))
  if (hit) throw new Error(`transaction touches linked address ${hit}`)
}

export type LookupResolver = (tables: Address[]) => Promise<Readonly<Record<Address, readonly Address[]>>>

export function guardSigner(
  signer: TransactionPartialSigner,
  linked: readonly Address[],
  resolve: LookupResolver = async () => ({}),
): TransactionPartialSigner {
  return {
    address: signer.address,
    async signTransactions(transactions, config) {
      const copies = transactions.map((transaction) =>
        Object.freeze({ ...transaction, messageBytes: copyBytes(transaction.messageBytes) }),
      )
      for (const copy of copies) {
        const message = getCompiledTransactionMessageDecoder().decode(copy.messageBytes)
        const tables = message.version === 0 ? (message.addressTableLookups ?? []).map((lookup) => lookup.lookupTableAddress) : []
        const linkedTable = tables.find((table) => linked.includes(table))
        if (linkedTable) throw new Error(`transaction touches linked address ${linkedTable}`)
        assertUnlinked(copy, linked, tables.length ? await resolve(tables) : {})
      }
      return signer.signTransactions(copies, config)
    },
  }
}

export function sameProvider(a: string, b: string): boolean {
  const provider = (url: string) => {
    const host = new URL(url).hostname.replace(/\.$/, '')
    return /^[\d.]+$|^\[/.test(host) ? host : host.split('.').slice(-2).join('.')
  }
  return provider(a) === provider(b)
}

export function sameBytes(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  return a.length === b.length && Array.from(a).every((byte, i) => byte === b[i])
}

function copyBytes(bytes: TransactionMessageBytes): TransactionMessageBytes {
  return new Uint8Array(bytes) as unknown as TransactionMessageBytes
}

function asText(bytes: ArrayLike<number>): string {
  return String.fromCharCode(...Array.from(bytes))
}
