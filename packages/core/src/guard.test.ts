import {
  type AccountMeta,
  AccountRole,
  type Address,
  address,
  appendTransactionMessageInstruction,
  assertIsTransactionWithinSizeLimit,
  blockhash,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  createTransactionMessage,
  generateKeyPairSigner,
  getAddressEncoder,
  type KeyPairSigner,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  verifySignature,
} from '@solana/kit'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { assertUnlinked, guardSigner, sameProvider, walletLinks } from './guard.ts'

const SYSTEM_PROGRAM = address('11111111111111111111111111111111')
const LIFETIME = { blockhash: blockhash('11111111111111111111111111111111'), lastValidBlockHeight: 0n }

function compile(feePayer: Address, accounts: AccountMeta[], data = new Uint8Array(12)) {
  const tx = compileTransaction(
    pipe(
      createTransactionMessage({ version: 1 }),
      (m) => setTransactionMessageFeePayer(feePayer, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(LIFETIME, m),
      (m) => appendTransactionMessageInstruction({ programAddress: SYSTEM_PROGRAM, accounts, data }, m),
    ),
  )
  assertIsTransactionWithinSizeLimit(tx)
  return tx
}

describe('tx guard', () => {
  let main: KeyPairSigner
  let alias: KeyPairSigner
  let sponsor: Address
  let mainLinks: Address[]
  beforeAll(async () => {
    main = await generateKeyPairSigner()
    alias = await generateKeyPairSigner()
    sponsor = (await generateKeyPairSigner()).address
    mainLinks = await walletLinks(main.address)
  })

  const aliasSigns = (): AccountMeta => ({ address: alias.address, role: AccountRole.WRITABLE_SIGNER })

  it('derives the canonical USDC and CASH (Token-2022) associated token accounts', async () => {
    const links = await walletLinks(address('97rSMQUukMDjA7PYErccyx7ZxbHvSDaeXp2ig5BwSrTf'))
    expect(links.slice(1)).toEqual(['3kd2wAbVrZsuveMrtH35MLM7HLgiV3yR3HbBwFgRLUdh', 'GfmEGoK699KsYw9uo32dJrhmy6UZwQ64LxSUWW1nCtc4'])
  })

  it('signs the bytes it checked even if the caller swaps them while signing', async () => {
    const clean = compile(sponsor, [aliasSigns(), { address: (await generateKeyPairSigner()).address, role: AccountRole.WRITABLE }])
    const evil = compile(sponsor, [aliasSigns(), { address: main.address, role: AccountRole.WRITABLE }])
    const checked = new Uint8Array(clean.messageBytes)
    const signing = guardSigner(alias, mainLinks).signTransactions([clean])
    ;(clean.messageBytes as unknown as Uint8Array).set(evil.messageBytes)
    const [signatures] = await signing
    const signature = signatures?.[alias.address]
    expect(signature).toBeDefined()
    expect(await verifySignature(alias.keyPair.publicKey, signature!, checked)).toBe(true)
    expect(await verifySignature(alias.keyPair.publicKey, signature!, evil.messageBytes)).toBe(false)
  })

  it('passes an alias tx paid by the sponsor', () => {
    expect(() => assertUnlinked(compile(sponsor, [aliasSigns()]), mainLinks)).not.toThrow()
  })

  it.each([
    ['fee payer', (m: Address) => [m, []] as const],
    ['co-signer', (m: Address) => [null, [{ address: m, role: AccountRole.READONLY_SIGNER }]] as const],
    ['recipient or refund destination', (m: Address) => [null, [{ address: m, role: AccountRole.WRITABLE }]] as const],
  ])('rejects the main wallet as %s', (_, place) => {
    const [feePayer, accounts] = place(main.address)
    const tx = compile(feePayer ?? sponsor, [aliasSigns(), ...accounts])
    expect(() => assertUnlinked(tx, mainLinks)).toThrow(main.address)
  })

  it("rejects the main wallet's USDC and CASH accounts as a recipient", () => {
    for (const account of mainLinks.slice(1)) {
      const tx = compile(sponsor, [aliasSigns(), { address: account, role: AccountRole.WRITABLE }])
      expect(() => assertUnlinked(tx, mainLinks)).toThrow(account)
    }
  })

  it('rejects the main wallet passed only inside instruction data', () => {
    const data = new Uint8Array([6, ...getAddressEncoder().encode(main.address)])
    expect(() => assertUnlinked(compile(sponsor, [aliasSigns()], data), mainLinks)).toThrow(main.address)
  })

  it("rejects the alias's USDC account inside a main wallet tx", async () => {
    const aliasLinks = await walletLinks(alias.address)
    const tx = compile(main.address, [
      { address: main.address, role: AccountRole.WRITABLE_SIGNER },
      { address: aliasLinks[1]!, role: AccountRole.WRITABLE },
    ])
    expect(() => assertUnlinked(tx, aliasLinks)).toThrow(aliasLinks[1])
  })

  describe('lookup tables', () => {
    let table: Address
    let other: Address
    beforeAll(async () => {
      table = (await generateKeyPairSigner()).address
      other = (await generateKeyPairSigner()).address
    })

    const loading = (account: Address, role: AccountRole = AccountRole.WRITABLE, at = table) =>
      compileTransaction(
        pipe(
          createTransactionMessage({ version: 0 }),
          (m) => setTransactionMessageFeePayer(sponsor, m),
          (m) => setTransactionMessageLifetimeUsingBlockhash(LIFETIME, m),
          (m) =>
            appendTransactionMessageInstruction(
              { programAddress: SYSTEM_PROGRAM, accounts: [aliasSigns(), { address: account, role }], data: new Uint8Array(12) },
              m,
            ),
          (m) => compressTransactionMessageUsingAddressLookupTables(m, { [at]: [other, account] }),
        ),
      )

    it('rejects a table the guard was not given', () => {
      expect(() => assertUnlinked(loading(main.address), mainLinks)).toThrow('not resolved')
    })

    it.each([AccountRole.WRITABLE, AccountRole.READONLY])('rejects the main wallet loaded through a resolved table (role %s)', (role) => {
      expect(() => assertUnlinked(loading(main.address, role), mainLinks, { [table]: [other, main.address] })).toThrow(main.address)
    })

    it('rejects a resolved table that does not cover the loaded index', () => {
      expect(() => assertUnlinked(loading(main.address), mainLinks, { [table]: [other] })).toThrow('no index')
    })

    it('refuses a linked address named as a lookup table before asking any RPC to resolve it', async () => {
      const resolve = vi.fn(async () => ({}))
      const tx = loading((await generateKeyPairSigner()).address, AccountRole.WRITABLE, main.address)
      assertIsTransactionWithinSizeLimit(tx)
      await expect(guardSigner(alias, mainLinks, resolve).signTransactions([tx])).rejects.toThrow(main.address)
      expect(resolve).not.toHaveBeenCalled()
    })

    it('passes when the resolved table loads only unrelated accounts', async () => {
      const unrelated = (await generateKeyPairSigner()).address
      expect(() => assertUnlinked(loading(unrelated), mainLinks, { [table]: [other, unrelated] })).not.toThrow()
    })
  })

  it('guarded signer refuses before the key signs and exposes no other way to sign', async () => {
    let signed = 0
    const counting = {
      address: alias.address,
      signTransactions: (txs: Parameters<KeyPairSigner['signTransactions']>[0]) => {
        signed += txs.length
        return alias.signTransactions(txs)
      },
    }
    const guarded = guardSigner(counting, mainLinks)
    const clean = compile(sponsor, [aliasSigns()])
    await expect(guarded.signTransactions([clean, compile(main.address, [aliasSigns()])])).rejects.toThrow(main.address)
    expect(signed).toBe(0)
    expect(Object.keys(guardSigner(alias, mainLinks)).sort()).toEqual(['address', 'signTransactions'])
    const [signatures] = await guarded.signTransactions([clean])
    expect(signatures?.[alias.address]).toBeDefined()
  })
})

describe('sameProvider', () => {
  it.each([
    ['https://mainnet.helius-rpc.com/?api-key=a', 'https://staked.helius-rpc.com/?api-key=b'],
    ['https://owner.example', 'https://owner.example:8443/rpc'],
    ['https://RPC.Example.com', 'https://rpc.example.com'],
    ['https://mainnet.helius-rpc.com./', 'https://staked.helius-rpc.com'],
    ['http://10.0.0.5:8899', 'http://10.0.0.5:8900'],
  ])('treats %s and %s as one provider', (a, b) => {
    expect(sameProvider(a, b)).toBe(true)
  })

  it.each([
    ['https://mainnet.helius-rpc.com', 'https://api.mainnet-beta.solana.com'],
    ['https://helius.example', 'https://quicknode.example'],
    ['https://a.quicknode.com.', 'https://b.helius.com.'],
    ['http://10.0.3.4:8899', 'http://192.168.3.4:8899'],
  ])('tells %s and %s apart', (a, b) => {
    expect(sameProvider(a, b)).toBe(false)
  })
})
