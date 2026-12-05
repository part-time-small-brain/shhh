import type { Address, Signature } from '@solana/kit'
import type { Clients } from './chain.ts'

export const PRIVACY_CASH_USDC_VAULT = 'Eedj2sjSCa4D7gYbbcJ1fZRUtP2gNn9QBF8LUhy1HkvJ' as Address
export const CLOAK_USDC_VAULT = '9rgTvN6BYFcaYLKYA2XqKuTiKQ24wgenLg6HWdF4kuA1' as Address
export const NIMBUS_USDC_VAULT = 'E3jzAVzHRSPPxRSbA3ckaiawY7vQA86MS6CoF7zSHaUQ' as Address
export const MAGICBLOCK_USDC_VAULT = 'EgUQeWLDL8QyduApWvAPZcEitcNKQKdnNuvLm16Db8Dy' as Address
export const CROWD_WINDOW_MS = 7 * 24 * 3_600_000
const PAGE = 1_000
const PARALLEL = 2
const BACKOFF_MS = 2_000
const ATTEMPTS = 5

type Balance = { accountIndex: number; uiTokenAmount: { amount: string } }
type ParsedTransaction = {
  transaction: { message: { accountKeys: readonly string[] } }
  meta: {
    preTokenBalances?: readonly Balance[] | null
    postTokenBalances?: readonly Balance[] | null
    loadedAddresses?: { writable: readonly string[]; readonly: readonly string[] }
  } | null
}

export function vaultDeposit(transaction: ParsedTransaction, vault: Address): bigint | undefined {
  const meta = transaction.meta
  if (!meta) return undefined
  const keys = [
    ...transaction.transaction.message.accountKeys,
    ...(meta.loadedAddresses?.writable ?? []),
    ...(meta.loadedAddresses?.readonly ?? []),
  ]
  const index = keys.indexOf(vault)
  if (index < 0) return undefined
  const amount = (balances: readonly Balance[] | null | undefined) =>
    BigInt(balances?.find((balance) => balance.accountIndex === index)?.uiTokenAmount.amount ?? '0')
  const delta = amount(meta.postTokenBalances) - amount(meta.preTokenBalances)
  return delta > 0n ? delta : undefined
}

export function crowdTracker({ rpc }: Clients, vault: Address) {
  const seen = new Map<Signature, { amount: bigint | undefined; at: number }>()
  let loaded = false

  async function refresh(now = Date.now()) {
    const fresh: { signature: Signature; at: number }[] = []
    let before: Signature | undefined
    for (;;) {
      const page = await rpc
        .getSignaturesForAddress(vault, before ? { limit: PAGE, before } : { limit: PAGE })
        .send()
      for (const entry of page) {
        const at = Number(entry.blockTime ?? 0n) * 1_000
        if (seen.has(entry.signature) || at < now - CROWD_WINDOW_MS) return finish(fresh, now)
        if (!entry.err) fresh.push({ signature: entry.signature, at })
      }
      if (page.length < PAGE) return finish(fresh, now)
      before = page.at(-1)?.signature
    }
  }

  async function read(signature: Signature) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await rpc.getTransaction(signature, { encoding: 'json', maxSupportedTransactionVersion: 1 }).send()
      } catch (error) {
        if (attempt >= ATTEMPTS) throw error
        await new Promise((resolve) => setTimeout(resolve, BACKOFF_MS * attempt))
      }
    }
  }

  async function finish(fresh: { signature: Signature; at: number }[], now: number) {
    const oldestFirst = fresh.reverse()
    for (let i = 0; i < oldestFirst.length; i += PARALLEL) {
      await Promise.all(
        oldestFirst.slice(i, i + PARALLEL).map(async ({ signature, at }) => {
          const transaction = await read(signature)
          const amount = transaction ? vaultDeposit(transaction as unknown as ParsedTransaction, vault) : undefined
          seen.set(signature, { amount, at })
        }),
      )
    }
    for (const [signature, entry] of seen) {
      if (entry.at < now - CROWD_WINDOW_MS) seen.delete(signature)
    }
    loaded = true
  }

  return {
    refresh,
    deposits: () =>
      loaded ? [...seen.values()].flatMap(({ amount, at }) => (amount === undefined ? [] : [{ amount, at }])) : undefined,
  }
}
