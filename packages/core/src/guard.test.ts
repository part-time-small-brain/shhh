import {
  AccountRole,
  type Address,
  address,
  appendTransactionMessageInstruction,
  blockhash,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  createTransactionMessage,
  generateKeyPairSigner,
  type AccountMeta,
  assertIsTransactionWithinSizeLimit,
  type KeyPairSigner,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from '@solana/kit'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertUnlinked, guardSigner, walletLinks } from './guard.ts'

const SYSTEM_PROGRAM = address('11111111111111111111111111111111')
const LIFETIME = { blockhash: blockhash('11111111111111111111111111111111'), lastValidBlockHeight: 0n }

function message(feePayer: Address, accounts: AccountMeta[]) {
  return pipe(
    createTransactionMessage({ version: 1 }),
    (m) => setTransactionMessageFeePayer(feePayer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(LIFETIME, m),
    (m) => appendTransactionMessageInstruction({ programAddress: SYSTEM_PROGRAM, accounts, data: new Uint8Array(12) }, m),
  )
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

  const aliasSigns = () => ({ address: alias.address, role: AccountRole.WRITABLE_SIGNER })

  it('derives the canonical USDC associated token account', async () => {
    const links = await walletLinks(address('97rSMQUukMDjA7PYErccyx7ZxbHvSDaeXp2ig5BwSrTf'))
    expect(links[1]).toBe('3kd2wAbVrZsuveMrtH35MLM7HLgiV3yR3HbBwFgRLUdh')
  })

  it('passes an alias tx paid by the sponsor', () => {
    const tx = compileTransaction(message(sponsor, [aliasSigns()]))
    expect(() => assertUnlinked(tx, mainLinks)).not.toThrow()
  })

  it('rejects the main wallet as fee payer', () => {
    const tx = compileTransaction(message(main.address, [aliasSigns()]))
    expect(() => assertUnlinked(tx, mainLinks)).toThrow(main.address)
  })

  it('rejects the main wallet as a co-signer', () => {
    const tx = compileTransaction(message(sponsor, [aliasSigns(), { address: main.address, role: AccountRole.READONLY_SIGNER }]))
    expect(() => assertUnlinked(tx, mainLinks)).toThrow(main.address)
  })

  it('rejects the main wallet as a recipient or refund destination', () => {
    const tx = compileTransaction(message(sponsor, [aliasSigns(), { address: main.address, role: AccountRole.WRITABLE }]))
    expect(() => assertUnlinked(tx, mainLinks)).toThrow(main.address)
  })

  it("rejects the main wallet's USDC account as a recipient", () => {
    const usdc = mainLinks[1]!
    const tx = compileTransaction(message(sponsor, [aliasSigns(), { address: usdc, role: AccountRole.WRITABLE }]))
    expect(() => assertUnlinked(tx, mainLinks)).toThrow(usdc)
  })

  it('rejects the alias inside a main wallet tx', async () => {
    const tx = compileTransaction(message(main.address, [{ address: alias.address, role: AccountRole.WRITABLE }]))
    expect(() => assertUnlinked(tx, [alias.address])).toThrow(alias.address)
  })

  it('rejects a tx that hides an account behind a lookup table', async () => {
    const lookupTable = (await generateKeyPairSigner()).address
    const v0 = pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayer(sponsor, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(LIFETIME, m),
      (m) =>
        appendTransactionMessageInstruction(
          {
            programAddress: SYSTEM_PROGRAM,
            accounts: [aliasSigns(), { address: main.address, role: AccountRole.WRITABLE }],
            data: new Uint8Array(12),
          },
          m,
        ),
      (m) => compressTransactionMessageUsingAddressLookupTables(m, { [lookupTable]: [main.address] }),
    )
    expect(() => assertUnlinked(compileTransaction(v0), mainLinks)).toThrow('lookup tables')
  })

  it('guarded signer refuses before the key signs, and signs clean txs', async () => {
    let signed = 0
    const guarded = guardSigner(
      {
        address: alias.address,
        signTransactions: (txs) => {
          signed += txs.length
          return alias.signTransactions(txs)
        },
      },
      mainLinks,
    )
    const leaky = compileTransaction(message(main.address, [aliasSigns()]))
    const clean = compileTransaction(message(sponsor, [aliasSigns()]))
    assertIsTransactionWithinSizeLimit(leaky)
    assertIsTransactionWithinSizeLimit(clean)
    await expect(guarded.signTransactions([clean, leaky])).rejects.toThrow(main.address)
    expect(signed).toBe(0)
    const [signatures] = await guarded.signTransactions([clean])
    expect(signatures?.[alias.address]).toBeDefined()
  })
})
