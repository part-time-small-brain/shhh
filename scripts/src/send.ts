import { readFileSync } from 'node:fs'
import {
  type Address,
  assertIsSendableTransaction,
  assertIsTransactionWithBlockhashLifetime,
  createKeyPairSignerFromBytes,
  createSolanaRpc,
  createSolanaRpcSubscriptions,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  type Instruction,
  type KeyPairSigner,
  sendAndConfirmTransactionFactory,
  signTransactionMessageWithSigners,
} from '@solana/kit'
import { poolTransaction } from '@shhh/sdk'

export type Watch<T> = { address: Address; decode: (data: Uint8Array) => T }

export function env(name: string, usage: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`set ${name}\n${usage}`)
  return value
}

export function bps(text: string): number {
  if (!/^\d{1,5}$/.test(text)) throw new Error(`bad bps: ${text}`)
  return Number(text)
}

export function usdcAtoms(text: string): bigint {
  const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(text)
  if (!match?.[1]) throw new Error(`bad USDC amount: ${text}`)
  return BigInt(match[1]) * 1_000_000n + BigInt((match[2] ?? '').padEnd(6, '0'))
}

export async function loadSigner(usage: string, path = env('KEYPAIR', usage)): Promise<KeyPairSigner> {
  const keypair = new Uint8Array(JSON.parse(readFileSync(path, 'utf8')) as number[])
  return createKeyPairSignerFromBytes(keypair)
}

export const print = (value: unknown) =>
  console.log(JSON.stringify(value, (_, field) => (typeof field === 'bigint' ? field.toString() : field), 2))

export async function fetchDecoded<T>(usage: string, watch: Watch<T>): Promise<T | null> {
  const { value } = await createSolanaRpc(env('RPC_URL', usage)).getAccountInfo(watch.address, { encoding: 'base64' }).send()
  return value ? watch.decode(Buffer.from(value.data[0], 'base64')) : null
}

export async function submit(usage: string, signer: KeyPairSigner, instructions: Instruction[], watch: Watch<unknown>) {
  const rpcUrl = env('RPC_URL', usage)
  const client = createSolanaRpc(rpcUrl)
  const { value: blockhash } = await client.getLatestBlockhash().send()
  const message = poolTransaction(signer, blockhash, instructions)
  const transaction = await signTransactionMessageWithSigners(message)
  console.log(`signer ${signer.address}`)
  if (!process.argv.includes('--send')) {
    const { value } = await client
      .simulateTransaction(getBase64EncodedWireTransaction(transaction), {
        encoding: 'base64',
        sigVerify: true,
        accounts: { addresses: [watch.address], encoding: 'base64' },
      })
      .send()
    const after = value.accounts?.[0]
    print({
      simulated: true,
      err: value.err,
      unitsConsumed: value.unitsConsumed,
      logs: value.logs,
      after: after ? watch.decode(Buffer.from(after.data[0], 'base64')) : null,
    })
    if (value.err) process.exit(1)
    return
  }
  assertIsSendableTransaction(transaction)
  assertIsTransactionWithBlockhashLifetime(transaction)
  console.log(`sending ${getSignatureFromTransaction(transaction)} (check it on an explorer before retrying)`)
  const rpcSubscriptions = createSolanaRpcSubscriptions(process.env.WS_URL ?? rpcUrl.replace(/^http/, 'ws'))
  await sendAndConfirmTransactionFactory({ rpc: client, rpcSubscriptions })(transaction, { commitment: 'confirmed' })
  console.log('confirmed')
}

export function main(run: () => Promise<void>) {
  run().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error)
    const cause = (error as { cause?: { context?: unknown } }).cause?.context
    if (cause) print(cause)
    process.exit(1)
  })
}
