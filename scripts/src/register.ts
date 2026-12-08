import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  createSolanaRpc,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  type Instruction,
  type KeyPairSigner,
  partiallySignTransactionMessageWithSigners,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
} from '@solana/kit'
import { PHOENIX_PROGRAM, type PoolKeys } from '@shhh/sdk'
import { print } from './send.ts'

const PHOENIX_API = 'https://perp-api.phoenix.trade'
const MAX_POSITIONS = 128

type ApiInstruction = { programId: string; data: number[]; keys: { pubkey: string; isSigner: boolean; isWritable: boolean }[] }
type Built = { instructions: ApiInstruction[]; traderPda: string; traderOnboarder: string; txFeePayer: string; maxPositions: number; includeRegisterTrader: boolean }

async function post<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(`${PHOENIX_API}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!response.ok) throw new Error(`${path} ${response.status}: ${await response.text()}`)
  return (await response.json()) as T
}

export function checkBuilt(built: Built, payer: string, trader: string): Instruction[] {
  if (built.traderPda !== trader) throw new Error(`Phoenix built for trader ${built.traderPda}, expected ${trader}`)
  if (built.txFeePayer !== payer) throw new Error(`Phoenix built for payer ${built.txFeePayer}, expected ${payer}`)
  if (built.maxPositions < 8) throw new Error(`max positions ${built.maxPositions} below the pool's 8`)
  return built.instructions.map((ix) => {
    if (ix.programId !== PHOENIX_PROGRAM) throw new Error(`refusing an instruction for ${ix.programId}`)
    for (const key of ix.keys) {
      if (key.isSigner && key.pubkey !== payer && key.pubkey !== built.traderOnboarder) {
        throw new Error(`refusing a signer ${key.pubkey}`)
      }
    }
    return {
      programAddress: PHOENIX_PROGRAM,
      accounts: ix.keys.map((key) => ({
        address: address(key.pubkey),
        role: key.isSigner
          ? key.isWritable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER
          : key.isWritable ? AccountRole.WRITABLE : AccountRole.READONLY,
      })),
      data: Uint8Array.from(ix.data),
    }
  })
}

export async function registerTrader(rpcUrl: string, signer: KeyPairSigner, keys: PoolKeys, send: boolean) {
  const request = { traderAuthority: keys.pool, txFeePayer: signer.address, maxPositions: MAX_POSITIONS }
  const built = await post<Built>('/v1/exchange/build-register-ixs', request)
  const instructions = checkBuilt(built, signer.address, keys.trader)
  const rpc = createSolanaRpc(rpcUrl)
  const { value: blockhash } = await rpc.getLatestBlockhash().send()
  const transaction = await partiallySignTransactionMessageWithSigners(
    pipe(
      createTransactionMessage({ version: 'legacy' }),
      (tx) => setTransactionMessageFeePayerSigner(signer, tx),
      (tx) => setTransactionMessageLifetimeUsingBlockhash(blockhash, tx),
      (tx) => appendTransactionMessageInstructions(instructions, tx),
    ),
  )
  const wire = getBase64EncodedWireTransaction(transaction)
  print({ trader: built.traderPda, onboarder: built.traderOnboarder, maxPositions: built.maxPositions, register: built.includeRegisterTrader })
  if (!send) {
    const { value } = await rpc.simulateTransaction(wire, { encoding: 'base64', sigVerify: false }).send()
    print({ simulated: true, err: value.err, unitsConsumed: value.unitsConsumed, logs: value.logs })
    if (value.err) process.exit(1)
    return
  }
  const sent = await post<{ signature: string }>('/v1/exchange/send-register-ixs', {
    ...request,
    transaction: wire,
    traderPdaIndex: 0,
    traderSubaccountIndex: 0,
  })
  console.log(`sent ${sent.signature}`)
}
