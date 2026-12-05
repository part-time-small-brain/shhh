import { POOL_PROGRAM, USDC_MINT } from '@nameless/sdk'
import { type Address, address, type createSolanaRpc, type Signature } from '@solana/kit'
import { short, usd } from './format.ts'

const PRIVACY_CASH = address('9fhQBbumKEFuXtMBDw8AaQyAjCorLGJQiS3skWZdQyQD')
const PAGE = 1000
const CAP = 300
const BATCH = 10

export type SeenTx = {
  signature: string
  at: number | undefined
  keys: Address[]
  owners: Address[]
  programs: Address[]
  usdc: bigint
  lamports: bigint
  paidOut: { to: Address; usdc: bigint } | undefined
}

export type History = { txs: SeenTx[]; complete: boolean; unreadable: number }

const sol = (lamports: bigint) => `${Number(lamports) / 1e9} SOL`
const size = (value: bigint) => (value < 0n ? -value : value)

export function summarize(tx: SeenTx): string {
  const moved = tx.usdc !== 0n ? usd(size(tx.usdc)) : tx.lamports !== 0n ? sol(size(tx.lamports)) : undefined
  const out = tx.usdc !== 0n ? tx.usdc < 0n : tx.lamports < 0n
  if (tx.programs.includes(PRIVACY_CASH)) {
    if (!moved) return 'Used Privacy Cash'
    return out ? `Deposited ${moved} into Privacy Cash` : `Received ${moved} from Privacy Cash`
  }
  if (tx.programs.includes(POOL_PROGRAM)) {
    if (tx.usdc < 0n) return `Deposited ${usd(-tx.usdc)} into the nameless pool`
    if (tx.usdc > 0n) return `Withdrew ${usd(tx.usdc)} from the nameless pool`
    if (tx.paidOut) return `Withdrew ${usd(tx.paidOut.usdc)} from the nameless pool straight to ${short(tx.paidOut.to)}, linking the two`
    return 'Traded or updated its nameless pool account'
  }
  return moved ? `Other transaction, ${moved} ${out ? 'out' : 'in'}` : 'Other transaction'
}

export function touching(txs: readonly SeenTx[], others: readonly Address[]): SeenTx[] {
  return txs.filter((tx) => [...tx.keys, ...tx.owners].some((key) => others.includes(key)))
}

export function verdict(wallet: History, account: History, shared: number): { level: 'green' | 'yellow' | 'red'; text: string } {
  if (shared > 0) {
    return { level: 'red', text: `${shared} transaction${shared === 1 ? '' : 's'} contain both your wallet and your private account, so anyone can link them.` }
  }
  const unreadable = wallet.unreadable + account.unreadable
  const gaps = [
    !wallet.complete && 'older wallet transactions were not checked',
    !account.complete && 'older private account transactions were not checked',
    unreadable > 0 && `${unreadable} transaction${unreadable === 1 ? '' : 's'} could not be read`,
  ].filter(Boolean)
  if (gaps.length) return { level: 'yellow', text: `No link in what we read, but ${gaps.join(', ')}: this is not a clean result.` }
  return {
    level: 'green',
    text: "No transaction contains both your wallet and your private account, checked back to your private account's first transaction.",
  }
}

type Rpc = ReturnType<typeof createSolanaRpc>

const fetchTx = (rpc: Rpc, signature: Signature) => rpc.getTransaction(signature, { encoding: 'json', maxSupportedTransactionVersion: 0 }).send()
type Loaded = NonNullable<Awaited<ReturnType<typeof fetchTx>>>

export async function history(rpc: Rpc, owner: Address, since?: number): Promise<History> {
  const signatures: { signature: Signature; blockTime: bigint | null }[] = []
  let complete = false
  for (let before: Signature | undefined; signatures.length < CAP; ) {
    const page = await rpc.getSignaturesForAddress(owner, before ? { limit: PAGE, before } : { limit: PAGE }).send()
    const kept = since === undefined ? page : page.filter((entry) => entry.blockTime === null || Number(entry.blockTime) * 1000 >= since)
    signatures.push(...kept)
    if (page.length < PAGE || kept.length < page.length) {
      complete = true
      break
    }
    before = page.at(-1)!.signature
  }
  const checked = signatures.slice(0, CAP)
  complete &&= checked.length === signatures.length
  const txs: SeenTx[] = []
  let unreadable = 0
  for (let at = 0; at < checked.length; at += BATCH) {
    const batch = checked.slice(at, at + BATCH)
    const loaded = await Promise.all(batch.map(({ signature }) => fetchTx(rpc, signature)))
    loaded.forEach((tx, i) => {
      if (!tx?.meta) unreadable++
      else txs.push(read(batch[i]!.signature, owner, tx))
    })
  }
  return { txs, complete, unreadable }
}

function read(signature: string, owner: Address, tx: Loaded): SeenTx {
  const meta = tx.meta!
  const keys = [...tx.transaction.message.accountKeys, ...(meta.loadedAddresses?.writable ?? []), ...(meta.loadedAddresses?.readonly ?? [])]
  const usdc = (balances: typeof meta.preTokenBalances, of: Address | undefined) =>
    BigInt(balances?.find((balance) => balance.owner === of && balance.mint === USDC_MINT)?.uiTokenAmount.amount ?? '0')
  const owners = [...(meta.preTokenBalances ?? []), ...(meta.postTokenBalances ?? [])].flatMap((balance) => (balance.owner ? [balance.owner] : []))
  const paidOut = (meta.postTokenBalances ?? [])
    .filter((balance) => balance.mint === USDC_MINT && balance.owner && balance.owner !== owner)
    .map((balance) => ({ to: balance.owner!, usdc: usdc(meta.postTokenBalances, balance.owner) - usdc(meta.preTokenBalances, balance.owner) }))
    .filter((change) => change.usdc > 0n)
    .sort((x, y) => (y.usdc > x.usdc ? 1 : -1))[0]
  const at = keys.indexOf(owner)
  return {
    signature,
    at: tx.blockTime === null ? undefined : Number(tx.blockTime) * 1000,
    keys,
    owners,
    programs: tx.transaction.message.instructions.map((instruction) => keys[instruction.programIdIndex]!),
    usdc: usdc(meta.postTokenBalances, owner) - usdc(meta.preTokenBalances, owner),
    lamports: at < 0 ? 0n : BigInt(meta.postBalances[at]!) - BigInt(meta.preBalances[at]!),
    paidOut,
  }
}
