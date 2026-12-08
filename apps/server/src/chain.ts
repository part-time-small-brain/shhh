import {
  decodeUserAccount,
  POOL_PROGRAM,
  type PoolKeys,
  poolTransaction,
  USER_ACCOUNT_FILTERS,
  type UserAccount,
} from '@shhh/sdk'
import {
  type Address,
  assertIsSendableTransaction,
  assertIsTransactionWithBlockhashLifetime,
  type Blockhash,
  compileTransaction,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  sendAndConfirmTransactionFactory,
  signTransactionMessageWithSigners,
  type SolanaRpcApiMainnet,
  type Rpc,
  type RpcSubscriptions,
  type SolanaRpcSubscriptionsApi,
  type TransactionSigner,
} from '@solana/kit'
import type { Chain } from './liquidator.ts'

export type Clients = { rpc: Rpc<SolanaRpcApiMainnet>; rpcSubscriptions: RpcSubscriptions<SolanaRpcSubscriptionsApi> }

const SIMULATION_LIFETIME = { blockhash: '11111111111111111111111111111111' as Blockhash, lastValidBlockHeight: 0n }
const RECONNECT_MS = 2_000
const CONFIRM_MS = 30_000
// a dead socket can look open, so the accounts are read again this often
const RELOAD_MS = 120_000

const bytes = (data: readonly [string, string]) => new Uint8Array(Buffer.from(data[0], 'base64'))

export function rpcChain({ rpc, rpcSubscriptions }: Clients, signer: TransactionSigner, keys: PoolKeys): Chain {
  const sendAndConfirm = sendAndConfirmTransactionFactory({ rpc, rpcSubscriptions })
  return {
    async pool() {
      const { value } = await rpc.getAccountInfo(keys.pool, { encoding: 'base64' }).send()
      if (!value) throw new Error('pool not initialized')
      return bytes(value.data)
    },
    async slot() {
      return await rpc.getSlot({ commitment: 'confirmed' }).send()
    },
    async simulate(instructions) {
      const transaction = compileTransaction(poolTransaction(signer, SIMULATION_LIFETIME, instructions))
      const { value } = await rpc
        .simulateTransaction(getBase64EncodedWireTransaction(transaction), {
          encoding: 'base64',
          sigVerify: false,
          replaceRecentBlockhash: true,
          accounts: { addresses: [keys.pool], encoding: 'base64' },
        })
        .send()
      const pool = value.accounts?.[0]
      return { err: value.err, poolAfter: pool ? bytes(pool.data) : null }
    },
    async send(instructions) {
      const { value: blockhash } = await rpc.getLatestBlockhash().send()
      const transaction = await signTransactionMessageWithSigners(poolTransaction(signer, blockhash, instructions))
      assertIsSendableTransaction(transaction)
      assertIsTransactionWithBlockhashLifetime(transaction)
      await sendAndConfirm(transaction, { commitment: 'confirmed', abortSignal: AbortSignal.timeout(CONFIRM_MS) })
      return getSignatureFromTransaction(transaction)
    },
  }
}

export function watchUsers(
  { rpc, rpcSubscriptions }: Clients,
  users: Map<Address, UserAccount>,
  log: (event: string, data: Record<string, unknown>) => void,
): Promise<void> {
  const seenAt = new Map<Address, bigint>()
  const update = (account: Address, slot: bigint, data: readonly [string, string]) => {
    if ((seenAt.get(account) ?? -1n) > slot) return
    seenAt.set(account, slot)
    users.set(account, decodeUserAccount(bytes(data)))
  }
  return new Promise((loaded) => {
    void (async () => {
      for (;;) {
        // kit keeps a failed subscribe cached until its subscribers abort
        const attempt = new AbortController()
        const reload = setTimeout(() => attempt.abort(), RELOAD_MS)
        try {
          const notifications = await rpcSubscriptions
            .programNotifications(POOL_PROGRAM, {
              encoding: 'base64',
              filters: USER_ACCOUNT_FILTERS,
              commitment: 'confirmed',
            })
            .subscribe({ abortSignal: attempt.signal })
          const iterator = notifications[Symbol.asyncIterator]()
          const next = iterator.next()
          next.catch(() => {})
          const existing = await rpc
            .getProgramAccounts(POOL_PROGRAM, {
              encoding: 'base64',
              filters: USER_ACCOUNT_FILTERS,
              commitment: 'confirmed',
              withContext: true,
            })
            .send()
          for (const { pubkey, account } of existing.value) update(pubkey, existing.context.slot, account.data)
          const open = new Set(existing.value.map(({ pubkey }) => pubkey))
          for (const account of users.keys()) if (!open.has(account) && (seenAt.get(account) ?? 0n) <= existing.context.slot) users.delete(account)
          loaded()
          for (let result = await next; !result.done; result = await iterator.next()) {
            update(result.value.value.pubkey, result.value.context.slot, result.value.value.account.data)
          }
        } catch (error) {
          log('users-stream-failed', { error: error instanceof Error ? error.message : String(error) })
        } finally {
          clearTimeout(reload)
          attempt.abort()
        }
        await new Promise((resolve) => setTimeout(resolve, RECONNECT_MS))
      }
    })()
  })
}
