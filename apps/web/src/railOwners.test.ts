import { deriveAlias } from '@nameless/core'
import { type Address, generateKeyPairSigner, getPublicKeyFromAddress, signBytes, verifySignature } from '@solana/kit'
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
