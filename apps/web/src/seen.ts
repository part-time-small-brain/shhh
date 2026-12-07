import { ata, discriminator, POOL_PROGRAM, USDC_MINT } from '@shhh/sdk'
import { RAIL_META } from '@shhh/rails/meta'
import { type Address, type createSolanaRpc, getBase58Encoder, type Signature } from '@solana/kit'
import { short, sol, usd } from './format.ts'

const RAIL_PROGRAMS = new Map<Address, string>(Object.values(RAIL_META).flatMap(({ name, programs }) => programs.map((program) => [program, name] as const)))
const CAP = 300
const BATCH = 10
const HOUR = 3_600_000
const LIQUIDATE = discriminator('liquidate')
// liquidate's accounts: liquidator, liquidator's user account, then the liquidated user account
const LIQUIDATED_ACCOUNT = 2
export const SHARED_PROVIDER_REASON =
  'One RPC provider serves both your wallet and your private account in this app: it sees both from the same IP and can link them, whatever the chain shows.'

type Verdict = { level: 'green' | 'yellow' | 'red'; text: string }

export type SeenTx = {
  signature: string
  at: number | undefined
  keys: Address[]
  owners: Address[]
  programs: Address[]
  usdc: bigint
  lamports: bigint
  paidOut: { to: Address; usdc: bigint } | undefined
  failed: boolean
  liquidates: Address[]
  liquidation: boolean
  touchesPoolAccount: boolean
}

export type History = { txs: SeenTx[]; complete: boolean; unreadable: number }

const size = (value: bigint) => (value < 0n ? -value : value)

export function summarize(tx: SeenTx): string {
  if (tx.failed) return tx.touchesPoolAccount ? 'Failed transaction touching its shhh pool account' : 'Failed transaction: only its fee was paid'
  if (tx.liquidation) return 'Liquidated: another account reduced or closed its shhh pool position'
  if (tx.touchesPoolAccount) return 'Other transaction touching its shhh pool account'
  const moved = tx.usdc !== 0n ? usd(size(tx.usdc)) : tx.lamports !== 0n ? sol(size(tx.lamports)) : undefined
  const out = tx.usdc !== 0n ? tx.usdc < 0n : tx.lamports < 0n
  const rail = tx.programs.map((program) => RAIL_PROGRAMS.get(program)).find(Boolean)
  if (rail) {
    if (!moved) return `Used ${rail}`
    return out ? `Deposited ${moved} into ${rail}` : `Received ${moved} from ${rail}`
  }
  if (tx.programs.includes(POOL_PROGRAM)) {
    if (tx.usdc < 0n) return `Deposited ${usd(-tx.usdc)} into the shhh pool`
    if (tx.usdc > 0n) return `Withdrew ${usd(tx.usdc)} from the shhh pool`
    if (tx.paidOut) return `Withdrew ${usd(tx.paidOut.usdc)} from the shhh pool straight to ${short(tx.paidOut.to)}, linking the two`
    return 'Traded or updated its shhh pool account'
  }
  return moved ? `Other transaction, ${moved} ${out ? 'out' : 'in'}` : 'Other transaction'
}

export function touching(txs: readonly SeenTx[], others: readonly Address[]): SeenTx[] {
  return txs.filter((tx) => [...tx.keys, ...tx.owners].some((key) => others.includes(key)))
}

export function withLiquidations(own: History, poolAccount: History, poolAddress: Address): History {
  const seen = new Set(own.txs.map((tx) => tx.signature))
  const liquidations = poolAccount.txs
    .filter((tx) => !seen.has(tx.signature))
    .map((tx) => (!tx.failed && tx.liquidates.includes(poolAddress) ? { ...tx, liquidation: true } : { ...tx, touchesPoolAccount: true }))
  return {
    txs: [...own.txs, ...liquidations].sort((a, b) => (b.at ?? 0) - (a.at ?? 0)),
    complete: own.complete && poolAccount.complete,
    unreadable: own.unreadable + poolAccount.unreadable,
  }
}

export function linkedSignatures(wallet: History, account: History, mainLinks: readonly Address[], aliasLinks: readonly Address[]): string[] {
  return [...new Set([...touching(wallet.txs, aliasLinks), ...touching(account.txs, mainLinks)].map((tx) => tx.signature))]
}

export function walletSince(account: History): number | undefined {
  if (!account.complete || account.txs.some((tx) => tx.at === undefined)) return undefined
  return Math.min(Date.now(), ...account.txs.map((tx) => tx.at!)) - HOUR
}

function railHop(from: History, to: History): string | undefined {
  return [...new Set(RAIL_PROGRAMS.values())].find((rail) => {
    const uses = (tx: SeenTx) => !tx.failed && tx.programs.some((program) => RAIL_PROGRAMS.get(program) === rail)
    const deposits = from.txs.filter((tx) => uses(tx) && (tx.usdc < 0n || (tx.usdc === 0n && tx.lamports < 0n)))
    const receipts = to.txs.filter((tx) => uses(tx) && (tx.usdc > 0n || tx.lamports > 0n))
    return deposits.some((deposit) => receipts.some((receipt) => receipt.at! >= deposit.at! && receipt.at! - deposit.at! < HOUR))
  })
}

export function verdict(wallet: History, account: History, shared: readonly string[], sharedProvider: boolean): Verdict {
  const result = onChain(wallet, account, shared)
  if (!sharedProvider || result.level === 'red') return result
  return { level: 'red', text: `${SHARED_PROVIDER_REASON} On-chain: ${result.text}` }
}

function onChain(wallet: History, account: History, shared: readonly string[]): Verdict {
  if (shared.length > 0) {
    return {
      level: 'red',
      text: `${shared.length === 1 ? '1 transaction contains' : `${shared.length} transactions contain`} both your wallet and your private account, so anyone can link them: ${shared.map(short).join(', ')}.`,
    }
  }
  const unreadable = wallet.unreadable + account.unreadable
  const undated = [...wallet.txs, ...account.txs].filter((tx) => tx.at === undefined).length
  const gaps = [
    !wallet.complete && 'older wallet transactions were not checked',
    !account.complete && 'older private account transactions were not checked',
    unreadable > 0 && `${unreadable} transaction${unreadable === 1 ? '' : 's'} could not be read`,
    undated > 0 && `${undated} transaction${undated === 1 ? ' has' : 's have'} no time, so timing could not be checked`,
  ].filter(Boolean)
  const hop = undated === 0 ? (railHop(wallet, account) ?? railHop(account, wallet)) : undefined
  if (hop) gaps.push(`a ${hop} deposit on one side and a ${hop} receipt on the other are less than an hour apart, so timing can link them`)
  if (gaps.length) return { level: 'yellow', text: `No link in what we read, but ${gaps.join(', ')}: this is not a clean result.` }
  return {
    level: 'green',
    text: "No transaction contains both your wallet and your private account, checked back to your private account's first transaction.",
  }
}

type Rpc = ReturnType<typeof createSolanaRpc>

const fetchTx = (rpc: Rpc, signature: Signature) => rpc.getTransaction(signature, { encoding: 'json', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }).send()
type Loaded = NonNullable<Awaited<ReturnType<typeof fetchTx>>>

async function signatures(rpc: Rpc, account: Address, since: number | undefined) {
  const listed = await rpc.getSignaturesForAddress(account, { limit: CAP + 1, commitment: 'confirmed' }).send()
  const checked = listed.slice(0, CAP)
  const reachesSince = since !== undefined && checked.some((entry) => entry.blockTime !== null && Number(entry.blockTime) * 1000 < since)
  return { checked, complete: listed.length <= CAP || reachesSince }
}

export async function history(rpc: Rpc, owner: Address, since?: number): Promise<History> {
  return historyOf(rpc, owner, [owner, await ata(owner, USDC_MINT)], since)
}

export const poolAccountHistory = (rpc: Rpc, account: Address) => historyOf(rpc, account, [account])

async function historyOf(rpc: Rpc, owner: Address, accounts: Address[], since?: number): Promise<History> {
  const lists = await Promise.all(accounts.map((account) => signatures(rpc, account, since)))
  const merged = new Map(lists.flatMap((list) => list.checked).map((entry) => [entry.signature, entry]))
  const checked = [...merged.values()].sort((a, b) => Number(b.blockTime ?? 0n) - Number(a.blockTime ?? 0n))
  const txs: SeenTx[] = []
  let unreadable = 0
  for (let at = 0; at < checked.length; at += BATCH) {
    const batch = checked.slice(at, at + BATCH)
    const loaded = await Promise.all(batch.map(({ signature }) => fetchTx(rpc, signature).catch(() => null)))
    loaded.forEach((tx, i) => {
      const message = tx?.transaction.message
      const tablesUnresolved = message !== undefined && 'addressTableLookups' in message && Boolean(message.addressTableLookups?.length) && !tx?.meta?.loadedAddresses
      if (!tx?.meta || tablesUnresolved) unreadable++
      else txs.push(read(batch[i]!.signature, owner, tx))
    })
  }
  return { txs, complete: lists.every((list) => list.complete), unreadable }
}

function read(signature: string, owner: Address, tx: Loaded): SeenTx {
  const meta = tx.meta!
  const keys = [...tx.transaction.message.accountKeys, ...(meta.loadedAddresses?.writable ?? []), ...(meta.loadedAddresses?.readonly ?? [])]
  const usdc = (balances: typeof meta.preTokenBalances, of: Address | undefined) =>
    (balances ?? [])
      .filter((balance) => balance.owner === of && balance.mint === USDC_MINT)
      .reduce((sum, balance) => sum + BigInt(balance.uiTokenAmount.amount), 0n)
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
    failed: meta.err !== null,
    liquidates: tx.transaction.message.instructions.flatMap((instruction) => {
      const data = getBase58Encoder().encode(instruction.data)
      const isLiquidate = keys[instruction.programIdIndex] === POOL_PROGRAM && LIQUIDATE.every((byte, i) => data[i] === byte)
      const target = keys[instruction.accounts[LIQUIDATED_ACCOUNT] ?? -1]
      return isLiquidate && target ? [target] : []
    }),
    liquidation: false,
    touchesPoolAccount: false,
  }
}
