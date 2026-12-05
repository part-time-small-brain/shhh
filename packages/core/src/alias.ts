import {
  type Address,
  createKeyPairSignerFromPrivateKeyBytes,
  getPublicKeyFromAddress,
  isSignatureBytes,
  signBytes,
  type TransactionPartialSigner,
  verifySignature,
} from '@solana/kit'
import { guardSigner, type LookupResolver, walletLinks } from './guard.ts'

export interface WalletMessageSigner {
  address: Address
  signMessage(message: Uint8Array): Promise<Uint8Array>
}

export type AliasSigner = TransactionPartialSigner & WalletMessageSigner

const CLOAK_PROGRAM = 'zh1eLd6rSphLejbFfJEneUwzHRfMKxgzrgkfwA6qRkW'
const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}'

function aliasMessage(origin: string, wallet: Address, index: number): Uint8Array {
  const url = URL.parse(origin)
  if (url?.origin !== origin) throw new Error(`not an origin: ${origin}`)
  if (!Number.isSafeInteger(index) || index < 0) throw new Error(`bad alias index: ${index}`)
  return new TextEncoder().encode(
    `${url.host} wants you to sign in with your Solana account:\n${wallet}\n\n` +
      `Create private trading alias ${index}. This signature is the key to that account: anyone who has it controls it. Only sign on ${url.host}.\n\n` +
      `URI: ${origin}\nVersion: 1`,
  )
}

export async function signDeterministic(wallet: WalletMessageSigner, message: Uint8Array): Promise<Uint8Array> {
  const first = await wallet.signMessage(message)
  const second = await wallet.signMessage(message)
  if (!isSignatureBytes(first) || !(await verifySignature(await getPublicKeyFromAddress(wallet.address), first, message))) {
    throw new Error('wallet returned an invalid signature')
  }
  if (second.length !== first.length || !first.every((byte, i) => byte === second[i])) {
    throw new Error('wallet signs non-deterministically; it cannot hold keys derived from its signature')
  }
  return first
}

export async function deriveAlias(
  wallet: WalletMessageSigner,
  origin: string,
  index: number,
  resolve?: LookupResolver,
): Promise<AliasSigner> {
  const signature = await signDeterministic(wallet, aliasMessage(origin, wallet.address, index))
  const seed = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(signature)))
  const alias = await createKeyPairSignerFromPrivateKeyBytes(seed)
  return {
    ...guardSigner(alias, await walletLinks(wallet.address), resolve),
    async signMessage(message) {
      if (!isNoteKeyMessage(origin, alias.address, message) && !isCloakRequest(alias.address, message)) {
        throw new Error("the private account only signs the note-key message of one of its plans, or Cloak's key registration and relay requests for itself")
      }
      return signBytes(alias.keyPair.privateKey, message)
    },
  }
}

export function noteKeyMessage(origin: string, owner: Address, plan: string): Uint8Array {
  const url = URL.parse(origin)
  if (url?.origin !== origin) throw new Error(`not an origin: ${origin}`)
  if (!/^[\w-]+$/.test(plan)) throw new Error(`bad plan id: ${plan}`)
  return new TextEncoder().encode(
    `${url.host} wants you to sign in with your Solana account:\n${owner}\n\n` +
      `Unlock the private notes for plan ${plan}. This signature is the key to the funds in that plan: anyone who has it can withdraw them. Only sign on ${url.host}.\n\n` +
      `URI: ${origin}\nVersion: 1`,
  )
}

function isCloakRequest(owner: Address, message: Uint8Array): boolean {
  const text = new TextDecoder().decode(message)
  const exact = new TextEncoder().encode(text)
  if (exact.length !== message.length || !exact.every((byte, i) => byte === message[i])) return false
  return (
    new RegExp(`^CLOAK_VIEWING_KEY_REGISTER\n${owner}\n${UUID}\n[0-9a-f]{64}$`).test(text) ||
    new RegExp(`^CLOAK_RELAY_REQUEST_AUTH_V1\n/transact\n${CLOAK_PROGRAM}\n${UUID}\n\\d{10}\n[0-9a-f]{64}$`).test(text)
  )
}

function isNoteKeyMessage(origin: string, owner: Address, message: Uint8Array): boolean {
  const plan = /Unlock the private notes for plan ([\w-]+)\./.exec(new TextDecoder().decode(message))?.[1]
  if (!plan) return false
  const expected = noteKeyMessage(origin, owner, plan)
  return expected.length === message.length && expected.every((byte, i) => byte === message[i])
}
