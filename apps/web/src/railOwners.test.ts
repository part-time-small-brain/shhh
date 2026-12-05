import { deriveAlias, walletLinks } from '@nameless/core'
import {
  AccountRole,
  type Address,
  appendTransactionMessageInstruction,
  type Blockhash,
  compileTransaction,
  createTransactionMessage,
  generateKeyPairSigner,
  getPublicKeyFromAddress,
  getTransactionDecoder,
  getTransactionEncoder,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  signBytes,
  verifySignature,
} from '@solana/kit'
import {
  AddressLookupTableAccount,
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'
import { describe, expect, it } from 'vitest'
import { aliasRailOwner, mainRailOwner } from './railOwners.ts'
import type { MainWallet } from './wallet.ts'

const TABLE = new PublicKey('HEN49U2ySJ85Vc78qprSW9y6mFDhs1NczRxyppNHjofe')

async function setup(tableHolds: (main: Address) => Address) {
  const main = await generateKeyPairSigner()
  const loaded = tableHolds(main.address)
  const wallet = { address: main.address, signMessage: (m: Uint8Array) => signBytes(main.keyPair.privateKey, m) }
  const alias = await deriveAlias(wallet, 'https://app.example', 0, async () => ({ [TABLE.toBase58() as Address]: [loaded] }))
  const instruction = new TransactionInstruction({
    programId: SystemProgram.programId,
    keys: [{ pubkey: new PublicKey(loaded), isSigner: false, isWritable: true }],
  })
  const message = new TransactionMessage({
    payerKey: new PublicKey(alias.address),
    recentBlockhash: Keypair.generate().publicKey.toBase58(),
    instructions: [instruction],
  }).compileToV0Message([
    new AddressLookupTableAccount({
      key: TABLE,
      state: { deactivationSlot: BigInt('18446744073709551615'), lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, addresses: [new PublicKey(loaded)] },
    }),
  ])
  return { main, alias, transaction: new VersionedTransaction(message) }
}

describe('aliasRailOwner', () => {
  it("puts the alias's signature in its slot of a lookup-table deposit, verifiable over the message", async () => {
    const rail = Keypair.generate().publicKey.toBase58() as Address
    const { alias, transaction } = await setup(() => rail)
    const signed = await aliasRailOwner(alias).signTransaction(transaction)
    const signature = signed.signatures[0]!
    expect(await verifySignature(await getPublicKeyFromAddress(alias.address), signature as never, signed.message.serialize())).toBe(true)
  })

  it('refuses before signing when the lookup table loads the main wallet', async () => {
    const { main, alias, transaction } = await setup((mainAddress) => mainAddress)
    await expect(aliasRailOwner(alias).signTransaction(transaction)).rejects.toThrow(main.address)
    expect(transaction.signatures[0]!.every((byte) => byte === 0)).toBe(true)
  })
})

describe('aliasRailOwner signing raw version 1 transactions for Nimbus', () => {
  const NIMBUS_POOL = 'nimBUs55CbjkNfy8UvK48DqFTY7L2mdkmZMQC9mk6LK' as Address
  const key = () => Keypair.generate().publicKey.toBase58() as Address
  const nimbusTx = (payer: Address, signers: Address[], touches: Address[] = []) =>
    new Uint8Array(
      getTransactionEncoder().encode(
        compileTransaction(
          pipe(
            createTransactionMessage({ version: 1 }),
            (m) => setTransactionMessageFeePayer(payer, m),
            (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: key() as unknown as Blockhash, lastValidBlockHeight: 0n }, m),
            (m) =>
              appendTransactionMessageInstruction(
                {
                  programAddress: NIMBUS_POOL,
                  accounts: [
                    ...signers.map((address) => ({ address, role: AccountRole.READONLY_SIGNER })),
                    ...touches.map((address) => ({ address, role: AccountRole.WRITABLE })),
                  ],
                  data: new Uint8Array([24, 0, 0]),
                },
                m,
              ),
          ),
        ),
      ),
    )

  it("signs only its own slot, leaving the platform wallet's for Nimbus, verifiable over the message", async () => {
    const { alias } = await setup(key)
    const platform = key()
    const signed = getTransactionDecoder().decode(await aliasRailOwner(alias).signWireTransaction!(nimbusTx(alias.address, [alias.address, platform])))
    expect(signed.signatures[platform]).toBeNull()
    expect(await verifySignature(await getPublicKeyFromAddress(alias.address), signed.signatures[alias.address]!, signed.messageBytes)).toBe(true)
  })

  it('refuses a transaction naming the main wallet or its USDC account', async () => {
    const { main, alias } = await setup(key)
    for (const linked of await walletLinks(main.address)) {
      await expect(aliasRailOwner(alias).signWireTransaction!(nimbusTx(alias.address, [alias.address, key()], [linked]))).rejects.toThrow(linked)
    }
  })

  it('refuses when the co-signing platform wallet is the main wallet', async () => {
    const { main, alias } = await setup(key)
    await expect(aliasRailOwner(alias).signWireTransaction!(nimbusTx(alias.address, [alias.address, main.address]))).rejects.toThrow(main.address)
  })

  it('refuses a transaction someone else pays for', async () => {
    const { alias } = await setup(key)
    const payer = key()
    await expect(aliasRailOwner(alias).signWireTransaction!(nimbusTx(payer, [alias.address]))).rejects.toThrow('pays for')
  })

  it('refuses a transaction that loads a lookup table, even one holding no linked account', async () => {
    const { alias, transaction } = await setup(key)
    await expect(aliasRailOwner(alias).signWireTransaction!(transaction.serialize())).rejects.toThrow('lookup table')
  })
})

describe('mainRailOwner', () => {
  it('signs raw version 1 transactions only for a wallet that declares it can, so Nimbus refuses the others at open', async () => {
    const signTransaction = async (wire: Uint8Array) => wire
    const main = (signsV1Transactions: boolean): MainWallet => ({
      address: Keypair.generate().publicKey.toBase58() as Address,
      accounts: [],
      signsV1Transactions,
      signMessage: async (m) => m,
      signTransaction,
    })
    expect(mainRailOwner(main(false)).signWireTransaction).toBeUndefined()
    expect(mainRailOwner(main(true)).signWireTransaction).toBe(signTransaction)
  })
})
