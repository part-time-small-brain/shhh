import {
  assertIsTransactionWithinSizeLimit,
  blockhash,
  compileTransaction,
  createKeyPairSignerFromPrivateKeyBytes,
  createTransactionMessage,
  generateKeyPairSigner,
  type KeyPairSigner,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  signBytes,
} from '@solana/kit'
import { beforeAll, describe, expect, it } from 'vitest'
import { deriveAlias, type WalletMessageSigner } from './alias.ts'

const ORIGIN = 'https://app.example'

function walletOf(key: KeyPairSigner, tamper: (sig: Uint8Array, call: number) => Uint8Array = (sig) => sig): WalletMessageSigner {
  let calls = 0
  return {
    address: key.address,
    signMessage: async (message) => tamper(new Uint8Array(await signBytes(key.keyPair.privateKey, message)), calls++),
  }
}

describe('deriveAlias', () => {
  let main: KeyPairSigner
  let other: KeyPairSigner
  beforeAll(async () => {
    main = await generateKeyPairSigner()
    other = await generateKeyPairSigner()
  })

  it('derives the pinned alias for a fixed wallet, so a message change that would strand funds fails here', async () => {
    const fixed = await createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(32).fill(7))
    expect(fixed.address).toBe('GmaDrppBC7P5ARKV8g3djiwP89vz1jLK23V2GBjuAEGB')
    expect((await deriveAlias(walletOf(fixed), ORIGIN, 0)).address).toBe('CP3AjcHe7GKcnz3sfepqFDWByUiN8rWN6TC6GvUNT9Gp')
    expect((await deriveAlias(walletOf(fixed), 'https://nameless.trade', 1)).address).toBe(
      '67KmQWTEKCH2eVcgeYn9rSQwxGcMXJtYJDTW9Yt21ii6',
    )
  })

  it('recovers the same alias from the same wallet, origin and index', async () => {
    const a = await deriveAlias(walletOf(main), ORIGIN, 0)
    const b = await deriveAlias(walletOf(main), ORIGIN, 0)
    expect(a.address).toBe(b.address)
    expect(a.address).not.toBe(main.address)
  })

  it('gives a different alias per index, origin and wallet', async () => {
    const base = (await deriveAlias(walletOf(main), ORIGIN, 0)).address
    const variants = await Promise.all([
      deriveAlias(walletOf(main), ORIGIN, 1),
      deriveAlias(walletOf(main), 'https://evil.example', 0),
      deriveAlias(walletOf(other), ORIGIN, 0),
    ])
    for (const v of variants) expect(v.address).not.toBe(base)
  })

  it('refuses a wallet whose second signature differs', async () => {
    const flaky = walletOf(main, (sig, call) => (call === 1 ? sig.map((b, i) => (i === 0 ? b ^ 1 : b)) : sig))
    await expect(deriveAlias(flaky, ORIGIN, 0)).rejects.toThrow('non-deterministically')
  })

  it('refuses a signature that is not from the wallet address', async () => {
    const impostor = { ...walletOf(other), address: main.address }
    await expect(deriveAlias(impostor, ORIGIN, 0)).rejects.toThrow('invalid signature')
  })

  it('refuses a constant or malformed signature', async () => {
    const zeros = { address: main.address, signMessage: async () => new Uint8Array(64) }
    const short = { address: main.address, signMessage: async () => new Uint8Array(63) }
    await expect(deriveAlias(zeros, ORIGIN, 0)).rejects.toThrow('invalid signature')
    await expect(deriveAlias(short, ORIGIN, 0)).rejects.toThrow('invalid signature')
  })

  it('returns only a guarded signer that refuses txs the deriving wallet pays for', async () => {
    const alias = await deriveAlias(walletOf(main), ORIGIN, 0)
    expect(Object.keys(alias).sort()).toEqual(['address', 'signTransactions'])
    const paidByMain = compileTransaction(
      pipe(
        createTransactionMessage({ version: 1 }),
        (m) => setTransactionMessageFeePayer(main.address, m),
        (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: blockhash('11111111111111111111111111111111'), lastValidBlockHeight: 0n }, m),
      ),
    )
    assertIsTransactionWithinSizeLimit(paidByMain)
    await expect(alias.signTransactions([paidByMain])).rejects.toThrow(main.address)
  })
})

describe('alias message', () => {
  let wallet: WalletMessageSigner
  beforeAll(async () => {
    wallet = walletOf(await generateKeyPairSigner())
  })

  it.each(['app.example', 'https://app.example/', 'https://app.example/path', 'null', ''])('rejects origin %j', async (origin) => {
    await expect(deriveAlias(wallet, origin, 0)).rejects.toThrow('not an origin')
  })

  it.each([-1, 1.5, Number.NaN, 2 ** 53])('rejects index %d', async (index) => {
    await expect(deriveAlias(wallet, ORIGIN, index)).rejects.toThrow('bad alias index')
  })
})
