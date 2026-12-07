import {
  appendTransactionMessageInstructions,
  type Blockhash,
  createTransactionMessage,
  type Instruction,
  pipe,
  setTransactionMessageConfig,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  type TransactionSigner,
} from '@solana/kit'

export const TRANSACTION_CONFIG = {
  computeUnitLimit: 1_400_000,
  loadedAccountsDataSizeLimit: 64 * 1024 * 1024,
  priorityFeeLamports: 50_000n,
}

export function poolTransaction(
  feePayer: TransactionSigner,
  blockhash: { blockhash: Blockhash; lastValidBlockHeight: bigint },
  instructions: Instruction[],
) {
  return pipe(
    createTransactionMessage({ version: 1 }),
    (tx) => setTransactionMessageFeePayerSigner(feePayer, tx),
    (tx) => setTransactionMessageLifetimeUsingBlockhash(blockhash, tx),
    (tx) => setTransactionMessageConfig(TRANSACTION_CONFIG, tx),
    (tx) => appendTransactionMessageInstructions(instructions, tx),
  )
}
