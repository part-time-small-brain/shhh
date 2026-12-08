import {
  type Address,
  createKeyPairFromPrivateKeyBytes,
  createSignerFromKeyPair,
  getBase16Decoder,
  getPublicKeyFromAddress,
  isSignatureBytes,
  type KeyPairSigner,
  signBytes,
  type TransactionPartialSigner,
  verifySignature,
} from '@solana/kit'
import { guardSigner, type LookupResolver, sameBytes, walletLinks } from './guard.ts'

export interface WalletMessageSigner {
  address: Address
  signMessage(message: Uint8Array): Promise<Uint8Array>
}

export type AliasSigner = TransactionPartialSigner & WalletMessageSigner

const CLOAK_PROGRAM = 'zh1eLd6rSphLejbFfJEneUwzHRfMKxgzrgkfwA6qRkW'
const FINGERPRINT_DOMAIN = new TextEncoder().encode('shhh known signature\n')
const PREDICTIONS_DOMAIN = new TextEncoder().encode('shhh predictions alias\n')
const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}'

function aliasMessage(origin: string, wallet: Address, index: number): Uint8Array {
  const url = URL.canParse(origin) ? new URL(origin) : undefined
  if (url?.origin !== origin) throw new Error(`not an origin: ${origin}`)
  if (!Number.isSafeInteger(index) || index < 0) throw new Error(`bad alias index: ${index}`)
  return new TextEncoder().encode(
    `${url.host} wants you to sign in with your Solana account:\n${wallet}\n\n` +
      `Create private trading alias ${index}. This signature is the key to that account: anyone who has it controls it. Only sign on ${url.host}.\n\n` +
      `URI: ${origin}\nVersion: 1`,
  )
}

export interface KnownSignatures {
  has(fingerprint: string): boolean
  add(fingerprint: string): void
}

// its own domain, because the perps key is the plain SHA-256 of the signature
async function fingerprintOf(signature: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array([...FINGERPRINT_DOMAIN, ...signature]))
  return getBase16Decoder().decode(new Uint8Array(digest))
}

export async function signDeterministic(wallet: WalletMessageSigner, message: Uint8Array, known?: KnownSignatures): Promise<Uint8Array> {
  const first = await wallet.signMessage(message)
  if (!isSignatureBytes(first) || !(await verifySignature(await getPublicKeyFromAddress(wallet.address), first, message))) {
    throw new Error('wallet returned an invalid signature')
  }
  const fingerprint = known && (await fingerprintOf(first))
  if (fingerprint && known.has(fingerprint)) return first
  if (!sameBytes(first, await wallet.signMessage(message))) {
    throw new Error('wallet signs non-deterministically; it cannot hold keys derived from its signature')
  }
  if (fingerprint) known.add(fingerprint)
  return first
}

export type AliasKeys = { perps: CryptoKeyPair; predictions: CryptoKeyPair }

export async function deriveAliases(
  wallet: WalletMessageSigner,
  origin: string,
  index: number,
  resolve?: LookupResolver,
  known?: KnownSignatures,
): Promise<{ perps: AliasSigner; predictions: AliasSigner; keys: AliasKeys }> {
  const signature = await signDeterministic(wallet, aliasMessage(origin, wallet.address, index), known)
  const keyOf = async (bytes: Uint8Array<ArrayBuffer>) => createKeyPairFromPrivateKeyBytes(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
  const keys = { perps: await keyOf(new Uint8Array(signature)), predictions: await keyOf(new Uint8Array([...PREDICTIONS_DOMAIN, ...signature])) }
  return { ...(await aliasesFrom(wallet.address, origin, keys, resolve)), keys }
}

export async function aliasesFrom(wallet: Address, origin: string, keys: AliasKeys, resolve?: LookupResolver): Promise<{ perps: AliasSigner; predictions: AliasSigner }> {
  const perps = await createSignerFromKeyPair(keys.perps)
  const predictions = await createSignerFromKeyPair(keys.predictions)
  const main = await walletLinks(wallet)
  const aliasSigner = async (alias: KeyPairSigner, other: Address): Promise<AliasSigner> => ({
    ...guardSigner(alias, [...main, ...(await walletLinks(other))], resolve),
    async signMessage(message) {
      if (!isNoteKeyMessage(origin, alias.address, message) && !cloakRequest(alias.address, message)) {
        throw new Error("the private account only signs the note-key message of one of its plans, or Cloak's key registration and relay requests for itself")
      }
      return signBytes(alias.keyPair.privateKey, message)
    },
  })
  return { perps: await aliasSigner(perps, predictions.address), predictions: await aliasSigner(predictions, perps.address) }
}

export async function deriveAlias(
  wallet: WalletMessageSigner,
  origin: string,
  index: number,
  resolve?: LookupResolver,
): Promise<AliasSigner> {
  return (await deriveAliases(wallet, origin, index, resolve)).perps
}

export function noteKeyMessage(origin: string, owner: Address, plan: string): Uint8Array {
  const url = URL.canParse(origin) ? new URL(origin) : undefined
  if (url?.origin !== origin) throw new Error(`not an origin: ${origin}`)
  if (!/^[\w-]+$/.test(plan)) throw new Error(`bad plan id: ${plan}`)
  return new TextEncoder().encode(
    `${url.host} wants you to sign in with your Solana account:\n${owner}\n\n` +
      `Unlock the private notes for plan ${plan}. This signature is the key to the funds in that plan: anyone who has it can withdraw them. Only sign on ${url.host}.\n\n` +
      `URI: ${origin}\nVersion: 1`,
  )
}

export function cloakRequest(owner: Address, message: Uint8Array): { registers: string } | 'relay' | undefined {
  const text = new TextDecoder().decode(message)
  if (!sameBytes(new TextEncoder().encode(text), message)) return undefined
  const registers = new RegExp(`^CLOAK_VIEWING_KEY_REGISTER\n${owner}\n${UUID}\n([0-9a-f]{64})$`).exec(text)?.[1]
  if (registers) return { registers }
  if (new RegExp(`^CLOAK_RELAY_REQUEST_AUTH_V1\n/transact\n${CLOAK_PROGRAM}\n${UUID}\n\\d{10}\n[0-9a-f]{64}$`).test(text)) return 'relay'
  return undefined
}

function isNoteKeyMessage(origin: string, owner: Address, message: Uint8Array): boolean {
  const plan = /Unlock the private notes for plan ([\w-]+)\./.exec(new TextDecoder().decode(message))?.[1]
  if (!plan) return false
  const expected = noteKeyMessage(origin, owner, plan)
  return sameBytes(expected, message)
}
