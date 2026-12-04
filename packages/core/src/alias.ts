import {
  type Address,
  createKeyPairSignerFromPrivateKeyBytes,
  getPublicKeyFromAddress,
  isSignatureBytes,
  type KeyPairSigner,
  verifySignature,
} from '@solana/kit'

export interface WalletMessageSigner {
  address: Address
  signMessage(message: Uint8Array): Promise<Uint8Array>
}

export function aliasMessage(origin: string, index: number): Uint8Array {
  if (URL.parse(origin)?.origin !== origin) throw new Error(`not an origin: ${origin}`)
  if (!Number.isSafeInteger(index) || index < 0) throw new Error(`bad alias index: ${index}`)
  return new TextEncoder().encode(
    `Private trading alias v1\norigin: ${origin}\nindex: ${index}\n\n` +
      `This signature is the key to your private trading account. Anyone who has it controls the account. Only sign on ${origin}.`,
  )
}

export async function deriveAlias(wallet: WalletMessageSigner, origin: string, index: number): Promise<KeyPairSigner> {
  const message = aliasMessage(origin, index)
  const first = await wallet.signMessage(message)
  const second = await wallet.signMessage(message)
  if (!isSignatureBytes(first) || !(await verifySignature(await getPublicKeyFromAddress(wallet.address), first, message))) {
    throw new Error('wallet returned an invalid signature')
  }
  if (!first.every((byte, i) => byte === second[i])) {
    throw new Error('wallet signs non-deterministically; it cannot hold an alias')
  }
  const seed = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(first)))
  return createKeyPairSignerFromPrivateKeyBytes(seed)
}
