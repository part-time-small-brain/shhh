import 'fake-indexeddb/auto'
import { deriveAliases } from '@shhh/core'
import { generateKeyPairSigner, signBytes } from '@solana/kit'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const ORIGIN = 'https://app.example'
const shared = { account: '' }
vi.mock('./config.ts', () => ({ ORIGIN: 'https://app.example', ALIAS_RPC_URL: 'https://alias.example', SERVER_URL: 'https://server.example' }))
vi.mock('./chain.ts', () => ({ lookupTables: async () => ({}) }))
vi.mock('./wallet.ts', () => ({
  findWallet: async (name: string) => (name === 'Test Wallet' ? { name } : undefined),
  connect: async (_: unknown, silent: boolean) => {
    if (!silent) throw new Error('a restore must never pop up the wallet')
    return { address: shared.account, accounts: [shared.account] }
  },
}))
const { forgetSession, hasKeptSession, keepSession, restoreSession } = await import('./session.ts')

const storage = new Map<string, string>()
vi.stubGlobal('sessionStorage', {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
  clear: () => storage.clear(),
})

async function connected() {
  const key = await generateKeyPairSigner()
  const wallet = { address: key.address, signMessage: async (message: Uint8Array) => new Uint8Array(await signBytes(key.keyPair.privateKey, message)) }
  const { keys, perps, predictions } = await deriveAliases(wallet, ORIGIN, 0)
  await keepSession('Test Wallet', { main: wallet as never, funder: undefined }, keys)
  shared.account = key.address
  return { main: key.address, perps: perps.address, predictions: predictions.address }
}

describe('kept session', () => {
  beforeEach(async () => {
    await forgetSession()
    storage.clear()
  })

  it('brings back the same private accounts after a refresh, through a silent reconnect of the same wallet', async () => {
    const { perps, predictions } = await connected()
    expect(hasKeptSession()).toBe(true)
    const session = await restoreSession()
    expect([session?.accounts.trading.signer.address, session?.accounts.predictions.signer.address]).toEqual([perps, predictions])
  })

  it('wipes the kept keys when the wallet now shares another account', async () => {
    await connected()
    shared.account = (await generateKeyPairSigner()).address
    expect(await restoreSession()).toBeUndefined()
    expect(hasKeptSession()).toBe(false)
  })

  it('starts a new tab clean and wipes what an earlier tab kept', async () => {
    await connected()
    const earlier = storage.get('shhh-tab')!
    storage.clear()
    expect(await restoreSession()).toBeUndefined()
    storage.set('shhh-tab', earlier)
    expect(await restoreSession()).toBeUndefined()
  })

  it('forgets the predictions terms with the session, so another wallet is asked again', async () => {
    await connected()
    storage.set('shhh-predictions-terms', 'yes')
    await forgetSession()
    expect(storage.get('shhh-predictions-terms')).toBeUndefined()
  })
})
