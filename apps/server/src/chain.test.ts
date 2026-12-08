import type { UserAccount } from '@shhh/sdk'
import {
  type Address,
  createDefaultRpcSubscriptionsTransport,
  createSolanaRpcSubscriptionsFromTransport,
  type RpcSubscriptionsChannel,
} from '@solana/kit'
import { expect, it, vi } from 'vitest'
import { type Clients, watchUsers } from './chain.ts'

type Message = { id: string }

function acceptingChannel(): RpcSubscriptionsChannel<unknown, unknown> {
  const listeners: ((message: unknown) => void)[] = []
  return {
    on(type, listener) {
      if (type === 'message') listeners.push(listener as (message: unknown) => void)
      return () => {}
    },
    async send(message) {
      const { id } = message as Message
      setTimeout(() => listeners.forEach((listener) => listener({ jsonrpc: '2.0', id, result: 1 })))
    },
  }
}

it('reconnects the users stream after a failed connect instead of reusing the failure', async () => {
  let connects = 0
  const createChannel = async () => {
    connects++
    if (connects === 1) throw new Error('WebSocket failed to connect')
    return acceptingChannel()
  }
  const rpcSubscriptions = createSolanaRpcSubscriptionsFromTransport(createDefaultRpcSubscriptionsTransport({ createChannel }))
  const rpc = {
    getProgramAccounts: () => ({ send: async () => ({ context: { slot: 1n }, value: [] }) }),
  }
  const failures: unknown[] = []
  await watchUsers(
    { rpc, rpcSubscriptions } as unknown as Clients,
    new Map<Address, UserAccount>(),
    (event, data) => event === 'users-stream-failed' && failures.push(data),
  )
  expect(failures).toHaveLength(1)
  expect(connects).toBe(2)
}, 10_000)

it('reads every account again when the stream goes quiet, and forgets the closed ones', async () => {
  vi.useFakeTimers()
  const rpcSubscriptions = createSolanaRpcSubscriptionsFromTransport(createDefaultRpcSubscriptionsTransport({ createChannel: async () => acceptingChannel() }))
  const users = new Map<Address, UserAccount>()
  const load = vi.fn(async () => ({ context: { slot: 1n }, value: [] }))
  void watchUsers({ rpc: { getProgramAccounts: () => ({ send: load }) }, rpcSubscriptions } as unknown as Clients, users, () => {})
  await vi.advanceTimersByTimeAsync(60_000)
  expect(load).toHaveBeenCalledTimes(1)
  users.set('closed' as Address, {} as UserAccount)
  await vi.advanceTimersByTimeAsync(90_000)
  expect(load).toHaveBeenCalledTimes(2)
  expect(users.size).toBe(0)
  vi.useRealTimers()
})
