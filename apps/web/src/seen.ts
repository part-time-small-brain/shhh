import { POOL_PROGRAM, USDC_MINT } from '@nameless/sdk'
import { type Address, address, type createSolanaRpc } from '@solana/kit'
import { usd } from './format.ts'

const PRIVACY_CASH = address('9fhQBbumKEFuXtMBDw8AaQyAjCorLGJQiS3skWZdQyQD')
const HISTORY = 20

export type SeenTx = {
  signature: string
  at: number | undefined
  keys: Address[]
  programs: Address[]
  usdc: bigint
  lamports: bigint
}

const sol = (lamports: bigint) => `${Number(lamports) / 1e9} SOL`
const size = (value: bigint) => (value < 0n ? -value : value)

export function summarize(tx: SeenTx): string {
  const moved = tx.usdc !== 0n ? usd(size(tx.usdc)) : tx.lamports !== 0n ? sol(size(tx.lamports)) : undefined
  const out = tx.usdc !== 0n ? tx.usdc < 0n : tx.lamports < 0n
  if (tx.programs.includes(PRIVACY_CASH)) return out ? `Deposited ${moved} into Privacy Cash` : `Received ${moved} from Privacy Cash`
  if (tx.programs.includes(POOL_PROGRAM)) {
    if (tx.usdc < 0n) return `Deposited ${usd(-tx.usdc)} into the nameless pool`
    if (tx.usdc > 0n) return `Withdrew ${usd(tx.usdc)} from the nameless pool`
    return 'Traded or updated its nameless pool account'
  }
  return moved ? `Other transaction, ${moved} ${out ? 'out' : 'in'}` : 'Other transaction'
}

export function touching(txs: readonly SeenTx[], others: readonly Address[]): SeenTx[] {
  return txs.filter((tx) => tx.keys.some((key) => others.includes(key)))
}

type Rpc = ReturnType<typeof createSolanaRpc>

export async function history(rpc: Rpc, owner: Address): Promise<SeenTx[]> {
  const signatures = await rpc.getSignaturesForAddress(owner, { limit: HISTORY }).send()
  const loaded = await Promise.all(
    signatures.map(({ signature }) => rpc.getTransaction(signature, { encoding: 'json', maxSupportedTransactionVersion: 0 }).send()),
  )
  return loaded.flatMap((tx, i) => {
    if (!tx?.meta) return []
    const { meta } = tx
    const keys = [...tx.transaction.message.accountKeys, ...(meta.loadedAddresses?.writable ?? []), ...(meta.loadedAddresses?.readonly ?? [])]
    const usdcOf = (balances: typeof meta.preTokenBalances) =>
      BigInt(balances?.find((balance) => balance.owner === owner && balance.mint === USDC_MINT)?.uiTokenAmount.amount ?? '0')
    const at = keys.indexOf(owner)
    return [
      {
        signature: signatures[i]!.signature,
        at: tx.blockTime === null ? undefined : Number(tx.blockTime) * 1000,
        keys,
        programs: tx.transaction.message.instructions.map((instruction) => keys[instruction.programIdIndex]!),
        usdc: usdcOf(meta.postTokenBalances) - usdcOf(meta.preTokenBalances),
        lamports: at < 0 ? 0n : BigInt(meta.postBalances[at]!) - BigInt(meta.preBalances[at]!),
      },
    ]
  })
}
