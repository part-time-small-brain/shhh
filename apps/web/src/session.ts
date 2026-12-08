import { type AliasKeys, type AliasSigner, aliasesFrom, sanctionsRefusal } from '@shhh/core'
import type { Address } from '@solana/kit'
import type { Account, AccountName } from './accounts.ts'
import { lookupTables } from './chain.ts'
import { ORIGIN } from './config.ts'
import { connect, findWallet, type MainWallet } from './wallet.ts'

export type Session = { main: MainWallet; funder: Address | undefined; accounts: Record<AccountName, Account> }
type Kept = { wallet: string; main: Address; funder: Address | undefined; keys: AliasKeys }

const DB = 'shhh-session'
const STORE = 'tab'
const TAB = 'shhh-tab'
const WALLET_WAIT_MS = 3_000

export function accountsOf({ perps, predictions }: { perps: AliasSigner; predictions: AliasSigner }): Session['accounts'] {
  return {
    trading: { name: 'trading', signer: perps, other: predictions.address },
    predictions: { name: 'predictions', signer: predictions, other: perps.address },
  }
}

function store<T>(mode: IDBTransactionMode, work: (tab: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const opening = indexedDB.open(DB, 1)
    opening.onupgradeneeded = () => opening.result.createObjectStore(STORE)
    opening.onerror = () => reject(opening.error)
    opening.onsuccess = () => {
      try {
        const request = work(opening.result.transaction(STORE, mode).objectStore(STORE))
        request.onsuccess = () => {
          opening.result.close()
          resolve(request.result)
        }
        request.onerror = () => reject(request.error)
      } catch (error) {
        reject(error)
      }
    }
  })
}

// the keys are non-extractable CryptoKeys: scripts on this origin can use them but never read them
export async function keepSession(wallet: string, session: Omit<Session, 'accounts'>, keys: AliasKeys): Promise<void> {
  const kept: Kept = { wallet, main: session.main.address, funder: session.funder, keys }
  const tab = sessionStorage.getItem(TAB) ?? crypto.randomUUID()
  sessionStorage.setItem(TAB, tab)
  await store('readwrite', (tabs) => tabs.put(kept, tab))
}

export const hasKeptSession = () => sessionStorage.getItem(TAB) !== null

export async function forgetSession(): Promise<void> {
  sessionStorage.clear()
  await store('readwrite', (tabs) => tabs.clear())
}

// a new tab starts clean: whatever another tab kept is wiped
async function kept(): Promise<Kept | undefined> {
  const tab = sessionStorage.getItem(TAB)
  if (!tab) {
    await store('readwrite', (tabs) => tabs.clear())
    return undefined
  }
  return store<Kept | undefined>('readonly', (tabs) => tabs.get(tab))
}

export async function restoreSession(): Promise<Session | undefined> {
  const saved = await kept()
  if (!saved) return undefined
  const tab = sessionStorage.getItem(TAB)
  const wallet = await findWallet(saved.wallet, WALLET_WAIT_MS)
  const gaveUp = new Promise<undefined>((resolve) => setTimeout(resolve, WALLET_WAIT_MS))
  const main = wallet && (await Promise.race([connect(wallet, true).catch(() => undefined), gaveUp]))
  if (main?.address !== saved.main || sanctionsRefusal([main.address, ...main.accounts, saved.funder])) {
    if (sessionStorage.getItem(TAB) === tab) await forgetSession()
    return undefined
  }
  return { main, funder: saved.funder, accounts: accountsOf(await aliasesFrom(main.address, ORIGIN, saved.keys, lookupTables)) }
}
