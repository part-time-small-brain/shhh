import type { AliasSigner } from '@nameless/core'
import type { RailOwner } from '@nameless/rails'
import type { Transaction } from '@solana/kit'
import { PublicKey, VersionedTransaction } from '@solana/web3.js'
import type { MainWallet } from './wallet.ts'

export function mainRailOwner(main: MainWallet): RailOwner {
  return {
    address: main.address,
    signMessage: main.signMessage,
    async signTransaction(transaction) {
      return VersionedTransaction.deserialize(await main.signTransaction(transaction.serialize()))
    },
    ...(main.signsV1Transactions && { signWireTransaction: main.signTransaction }),
  }
}

export function aliasRailOwner(alias: AliasSigner): RailOwner {
  return {
    address: alias.address,
    signMessage: alias.signMessage,
    async signTransaction(transaction) {
      const { header, staticAccountKeys } = transaction.message
      const signers = staticAccountKeys.slice(0, header.numRequiredSignatures).map((key) => [key.toBase58(), null])
      const unsigned = { messageBytes: transaction.message.serialize(), signatures: Object.fromEntries(signers) } as unknown as Transaction
      const [signatures] = await alias.signTransactions([unsigned as Parameters<AliasSigner['signTransactions']>[0][number]])
      const signature = signatures?.[alias.address]
      if (!signature) throw new Error('the private account did not sign')
      transaction.addSignature(new PublicKey(alias.address), signature)
      return transaction
    },
  }
}
