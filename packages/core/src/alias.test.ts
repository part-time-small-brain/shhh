import {
  AccountRole,
  type Address,
  address,
  appendTransactionMessageInstruction,
  assertIsTransactionWithinSizeLimit,
  blockhash,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  createKeyPairSignerFromPrivateKeyBytes,
  createTransactionMessage,
  generateKeyPairSigner,
  getPublicKeyFromAddress,
  type KeyPairSigner,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  signBytes,
  verifySignature,
} from '@solana/kit'
import { beforeAll, describe, expect, it } from 'vitest'
import { aliasesFrom, deriveAlias, deriveAliases, noteKeyMessage, type WalletMessageSigner } from './alias.ts'
import { walletLinks } from './guard.ts'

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
    expect((await deriveAlias(walletOf(fixed), 'https://app.shhh.markets', 1)).address).toBe(
      '9xcQpyt6H1UvUVdVv77ExJEJuZatkqdSryY8U2kY7X5d',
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

  it('asks a wallet it knows only once, for the same alias, and keeps nothing a key could come from', async () => {
    const seen = new Set<string>()
    let asked = 0
    const counted = walletOf(main, (sig) => (asked++, sig))
    const first = await deriveAliases(counted, ORIGIN, 0, undefined, seen)
    expect(asked).toBe(2)
    const again = await deriveAliases(counted, ORIGIN, 0, undefined, seen)
    expect(asked).toBe(3)
    expect([again.perps.address, again.predictions.address]).toEqual([first.perps.address, first.predictions.address])
    expect(seen.size).toBe(1)
    const fromFingerprint = await createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(Buffer.from([...seen][0]!, 'hex')))
    expect([first.perps.address, first.predictions.address]).not.toContain(fromFingerprint.address)
    await deriveAliases(walletOf(other, (sig) => (asked++, sig)), ORIGIN, 0, undefined, seen)
    expect(asked).toBe(5)
  })

  it('never remembers a wallet whose signatures differ, so it is refused every time', async () => {
    const seen = new Set<string>()
    const flaky = () => walletOf(main, (sig, call) => (call === 1 ? sig.map((b, i) => (i === 0 ? b ^ 1 : b)) : sig))
    for (let i = 0; i < 2; i++) await expect(deriveAliases(flaky(), ORIGIN, 0, undefined, seen)).rejects.toThrow('non-deterministically')
    expect(seen.size).toBe(0)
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

  it('returns a guarded signer that refuses txs the deriving wallet pays for, and nothing else', async () => {
    const alias = await deriveAlias(walletOf(main), ORIGIN, 0)
    expect(Object.keys(alias).sort()).toEqual(['address', 'signMessage', 'signTransactions'])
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

  it('rebuilds the same guarded signers from kept keys, which can never be read back out', async () => {
    const fresh = await deriveAliases(walletOf(main), ORIGIN, 0)
    const again = await aliasesFrom(main.address, ORIGIN, fresh.keys)
    expect([again.perps.address, again.predictions.address]).toEqual([fresh.perps.address, fresh.predictions.address])
    for (const key of [fresh.keys.perps.privateKey, fresh.keys.predictions.privateKey]) {
      expect(key.extractable).toBe(false)
      await expect(crypto.subtle.exportKey('pkcs8', key)).rejects.toThrow()
    }
    const paidByMain = compileTransaction(
      pipe(
        createTransactionMessage({ version: 1 }),
        (m) => setTransactionMessageFeePayer(main.address, m),
        (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: blockhash('11111111111111111111111111111111'), lastValidBlockHeight: 0n }, m),
      ),
    )
    await expect(again.perps.signTransactions([paidByMain])).rejects.toThrow(main.address)
    await expect(again.perps.signMessage(new Uint8Array([1, 2, 3]))).rejects.toThrow('only signs')
  })
})

describe('deriveAliases', () => {
  let main: KeyPairSigner
  beforeAll(async () => {
    main = await generateKeyPairSigner()
  })

  const touching = (payer: Address, account: Address) => {
    const tx = compileTransaction(
      pipe(
        createTransactionMessage({ version: 1 }),
        (m) => setTransactionMessageFeePayer(payer, m),
        (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: blockhash('11111111111111111111111111111111'), lastValidBlockHeight: 0n }, m),
        (m) => appendTransactionMessageInstruction({ programAddress: address('11111111111111111111111111111111'), accounts: [{ address: account, role: AccountRole.WRITABLE }], data: new Uint8Array(4) }, m),
      ),
    )
    assertIsTransactionWithinSizeLimit(tx)
    return tx
  }

  it('pins a predictions alias apart from the perps alias, from the one wallet signature pair', async () => {
    const fixed = await createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(32).fill(7))
    let prompts = 0
    const counting = walletOf(fixed, (sig) => (prompts++, sig))
    const { perps, predictions } = await deriveAliases(counting, ORIGIN, 0)
    expect(perps.address).toBe('CP3AjcHe7GKcnz3sfepqFDWByUiN8rWN6TC6GvUNT9Gp')
    expect(predictions.address).toBe('2U3YNmbiAt5ASvLdBAUK32vZgWpepo8KF6SyXGCFpV7o')
    expect(prompts).toBe(2)
    expect((await deriveAlias(walletOf(fixed), ORIGIN, 0)).address).toBe(perps.address)
  })

  it("refuses any transaction touching the other alias or its USDC account, from either side", async () => {
    const { perps, predictions } = await deriveAliases(walletOf(main), ORIGIN, 0)
    const [, perpsUsdc] = await walletLinks(perps.address)
    const [, predictionsUsdc] = await walletLinks(predictions.address)
    await expect(predictions.signTransactions([touching(predictions.address, perps.address)])).rejects.toThrow(perps.address)
    await expect(predictions.signTransactions([touching(predictions.address, perpsUsdc!)])).rejects.toThrow(perpsUsdc!)
    await expect(perps.signTransactions([touching(perps.address, predictionsUsdc!)])).rejects.toThrow(predictionsUsdc!)
    await expect(predictions.signTransactions([touching(main.address, predictions.address)])).rejects.toThrow(main.address)
    const [signatures] = await predictions.signTransactions([touching(predictions.address, (await generateKeyPairSigner()).address)])
    expect(signatures?.[predictions.address]).toBeDefined()
  })

  it("signs only its own plans' note-key messages, not the perps alias's", async () => {
    const { perps, predictions } = await deriveAliases(walletOf(main), ORIGIN, 0)
    await expect(predictions.signMessage(noteKeyMessage(ORIGIN, perps.address, 'plan-1'))).rejects.toThrow('only signs')
    await expect(predictions.signMessage(noteKeyMessage(ORIGIN, predictions.address, 'plan-1'))).resolves.toHaveLength(64)
  })
})

describe('alias as a rail owner', () => {
  let main: KeyPairSigner
  beforeAll(async () => {
    main = await generateKeyPairSigner()
  })

  const signIn = (account: string, host = 'app.example') =>
    new TextEncoder().encode(`${host} wants you to sign in with your Solana account:\n${account}\n\nUnlock notes.\n\nURI: ${ORIGIN}\nVersion: 1`)

  it('signs only its own plan note-key message, verifiably', async () => {
    const alias = await deriveAlias(walletOf(main), ORIGIN, 0)
    const message = noteKeyMessage(ORIGIN, alias.address, 'plan-1')
    const signature = await alias.signMessage(message)
    expect(await verifySignature(await getPublicKeyFromAddress(alias.address), signature as never, message)).toBe(true)
  })

  it('refuses anything else: another site, the main wallet named, any other sign-in body, a tampered note-key message, a transaction message, bad UTF-8, plain text', async () => {
    const alias = await deriveAlias(walletOf(main), ORIGIN, 0)
    const tx = compileTransaction(
      pipe(
        createTransactionMessage({ version: 0 }),
        (m) => setTransactionMessageFeePayer(alias.address, m),
        (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: blockhash('11111111111111111111111111111111'), lastValidBlockHeight: 0n }, m),
      ),
    )
    const tampered = noteKeyMessage(ORIGIN, alias.address, 'plan-1')
    tampered[tampered.length - 1] = 0x32
    for (const message of [
      signIn(alias.address),
      signIn(alias.address, 'evil.example'),
      signIn(main.address),
      noteKeyMessage(ORIGIN, main.address, 'plan-1'),
      noteKeyMessage('https://evil.example', alias.address, 'plan-1'),
      tampered,
      new Uint8Array(tx.messageBytes),
      new Uint8Array([0xff, 0xfe, ...signIn(alias.address)]),
      new TextEncoder().encode(`please sign\n${alias.address}`),
    ]) {
      await expect(alias.signMessage(message)).rejects.toThrow('only signs the note-key message')
    }
  })

  describe("Cloak's requests", () => {
    const NONCE = '3f2c8a4e-9b1d-4c7e-8a2f-6d5e4c3b2a19'
    const HEX = 'ab'.repeat(32)
    const CLOAK = 'zh1eLd6rSphLejbFfJEneUwzHRfMKxgzrgkfwA6qRkW'
    const text = (value: string) => new TextEncoder().encode(value)
    const registration = (account: string) => text(`CLOAK_VIEWING_KEY_REGISTER\n${account}\n${NONCE}\n${HEX}`)
    const request = (endpoint = '/transact', program = CLOAK) => text(`CLOAK_RELAY_REQUEST_AUTH_V1\n${endpoint}\n${program}\n${NONCE}\n1796450000\n${HEX}`)

    it('signs the viewing-key challenge for its own address, also with an uppercase nonce as the SDK accepts, and a relay request, verifiably', async () => {
      const alias = await deriveAlias(walletOf(main), ORIGIN, 0)
      const upperNonce = text(`CLOAK_VIEWING_KEY_REGISTER\n${alias.address}\n${NONCE.toUpperCase()}\n${HEX}`)
      for (const message of [registration(alias.address), upperNonce, request()]) {
        const signature = await alias.signMessage(message)
        expect(await verifySignature(await getPublicKeyFromAddress(alias.address), signature as never, message)).toBe(true)
      }
    })

    it('refuses a challenge for another account, another endpoint or program, extra lines, a BOM, uppercase key hex, or a nonce that is not a v4 UUID', async () => {
      const alias = await deriveAlias(walletOf(main), ORIGIN, 0)
      for (const message of [
        registration(main.address),
        request('/transact_swap'),
        request('/transact', main.address),
        text(`${new TextDecoder().decode(request())}\nsend everything to ${main.address}`),
        new Uint8Array([0xef, 0xbb, 0xbf, ...request()]),
        text(`CLOAK_VIEWING_KEY_REGISTER\n${alias.address}\n${NONCE}\n${HEX.toUpperCase()}`),
        text(`CLOAK_VIEWING_KEY_REGISTER\n${alias.address}\n${NONCE}\n${HEX}\n`),
        text(`CLOAK_VIEWING_KEY_REGISTER\n${alias.address}\n${NONCE.replace('-4', '-1')}\n${HEX}`),
      ]) {
        await expect(alias.signMessage(message)).rejects.toThrow('only signs the note-key message')
      }
    })
  })

  describe('lookup tables', () => {
    const SYSTEM = address('11111111111111111111111111111111')
    const table = address('HEN49U2ySJ85Vc78qprSW9y6mFDhs1NczRxyppNHjofe')
    const loading = (payer: Address, account: Address) => {
      const tx = compileTransaction(
        pipe(
          createTransactionMessage({ version: 0 }),
          (m) => setTransactionMessageFeePayer(payer, m),
          (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: blockhash('11111111111111111111111111111111'), lastValidBlockHeight: 0n }, m),
          (m) => appendTransactionMessageInstruction({ programAddress: SYSTEM, accounts: [{ address: account, role: AccountRole.WRITABLE }], data: new Uint8Array(4) }, m),
          (m) => compressTransactionMessageUsingAddressLookupTables(m, { [table]: [account] }),
        ),
      )
      assertIsTransactionWithinSizeLimit(tx)
      return tx
    }

    it('signs a v0 tx whose resolved table loads only rail accounts', async () => {
      const rail = (await generateKeyPairSigner()).address
      const asked: Address[][] = []
      const alias = await deriveAlias(walletOf(main), ORIGIN, 0, async (tables) => {
        asked.push(tables)
        return { [table]: [rail] }
      })
      const [signatures] = await alias.signTransactions([loading(alias.address, rail)])
      expect(signatures?.[alias.address]).toBeDefined()
      expect(asked).toEqual([[table]])
    })

    it('refuses the main wallet loaded through a resolved table, and any table it cannot resolve', async () => {
      const resolving = await deriveAlias(walletOf(main), ORIGIN, 0, async () => ({ [table]: [main.address] }))
      await expect(resolving.signTransactions([loading(resolving.address, main.address)])).rejects.toThrow(main.address)
      const blind = await deriveAlias(walletOf(main), ORIGIN, 0)
      await expect(blind.signTransactions([loading(blind.address, main.address)])).rejects.toThrow('not resolved')
    })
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
