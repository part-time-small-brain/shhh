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
      if (!isSignInFor(alias.address, new URL(origin).host, message)) {
        throw new Error('the private account only signs our sign-in messages that name it')
      }
      return signBytes(alias.keyPair.privateKey, message)
    },
  }
}

function isSignInFor(account: Address, host: string, message: Uint8Array): boolean {
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(message)
  } catch {
    return false
  }
  const [intro, named] = text.split('\n')
  return intro === `${host} wants you to sign in with your Solana account:` && named === account
}
