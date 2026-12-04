import { readFileSync } from 'node:fs'
import {
  address,
  appendTransactionMessageInstructions,
  assertIsSendableTransaction,
  assertIsTransactionWithBlockhashLifetime,
  createKeyPairSignerFromBytes,
  createSolanaRpc,
  createSolanaRpcSubscriptions,
  createTransactionMessage,
  getAddressDecoder,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  type Instruction,
  pipe,
  sendAndConfirmTransactionFactory,
  setTransactionMessageConfig,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
} from '@solana/kit'
import vectors from '../../testdata/vectors.json' with { type: 'json' }
import {
  addMarket,
  bps,
  CANONICAL_MINT,
  createAta,
  fundInsurance,
  initPool,
  type MarketParams,
  PHOENIX_GLOBAL_CONFIG,
  PHOENIX_PROGRAM,
  type PhoenixTail,
  poolKeys,
  setCaps,
  setPaused,
  setProtocolFee,
  USDC_MINT,
  usdcAtoms,
} from './instructions.ts'

const USER_CAP = 50_000_000n
const POOL_CAP = 500_000_000n
const MARKETS: MarketParams[] = [
  {
    index: 0,
    symbol: 'SOL',
    orderbook: address('71Si24E4uc3oCaPbPZTozC1ptSNNqygjjebxSmErSsC2'),
    imBps: 2000,
    mmBps: 1000,
    liqFeeBps: 50,
  },
  {
    index: 1,
    symbol: 'BTC',
    orderbook: address('AXFz1MuzMUBHi5UKJuK3FDCQ73o3rSzubGU2mPr4LLU7'),
    imBps: 2000,
    mmBps: 1000,
    liqFeeBps: 50,
  },
]
const SNAPSHOT_URL = 'https://perp-api.phoenix.trade/v1/exchange/snapshot'
const USAGE = `usage: pnpm admin <command> [--send]
  status
  init                       pool token accounts, init_pool ($50 user / $500 pool caps), SOL and BTC markets, paused
  fee <bps>                  protocol fee, 0-10
  caps <user usdc> <pool usdc>
  pause | unpause
  fund-insurance <usdc>      from the keypair's USDC account
env: RPC_URL (mainnet), KEYPAIR (admin or funder keypair file), WS_URL (default: RPC_URL as ws)
without --send the transaction is only simulated and the pool state after it is printed`

type Snapshot = {
  exchange: {
    programId: string
    globalConfig: string
    canonicalMint: string
    usdcMint: string
    globalVault: string
    globalTraderIndex: string[]
    activeTraderBuffer: string[]
  }
}

function env(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`set ${name}\n${USAGE}`)
  return value
}

async function loadPhoenixTail(): Promise<PhoenixTail> {
  const response = await fetch(SNAPSHOT_URL)
  if (!response.ok) throw new Error(`${SNAPSHOT_URL}: ${response.status}`)
  const { exchange } = (await response.json()) as Snapshot
  if (
    exchange.programId !== PHOENIX_PROGRAM ||
    exchange.globalConfig !== PHOENIX_GLOBAL_CONFIG ||
    exchange.usdcMint !== USDC_MINT ||
    exchange.canonicalMint !== CANONICAL_MINT
  ) {
    throw new Error('Phoenix snapshot does not match the pinned program, config or mints')
  }
  return {
    globalVault: address(exchange.globalVault),
    globalTraderIndex: exchange.globalTraderIndex.map(address),
    activeTraderBuffer: exchange.activeTraderBuffer.map(address),
  }
}

function offsets(fields: (string | number)[][]) {
  const byName = new Map(fields.map(([name, , offset]) => [name, Number(offset)]))
  return (name: string) => {
    const offset = byName.get(name)
    if (offset === undefined) throw new Error(`vectors.json has no field ${name}`)
    return offset
  }
}

function decodePool(data: Uint8Array) {
  const pool = offsets(vectors.accounts.Pool.fields)
  const market = offsets(vectors.accounts.MarketConfig.fields)
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const pubkey = (offset: number) => getAddressDecoder().decode(data.subarray(offset, offset + 32))
  const markets = []
  for (let index = 0; index < 8; index++) {
    const base = pool('markets') + index * vectors.accounts.MarketConfig.size
    const phoenixMarket = pubkey(base + market('phoenix_market'))
    if (phoenixMarket === '11111111111111111111111111111111') continue
    markets.push({
      index,
      symbol: new TextDecoder().decode(data.subarray(base, base + 8)).replace(/\0+$/, ''),
      phoenixMarket,
      assetId: view.getUint32(base + market('asset_id'), true),
      tickSize: view.getBigUint64(base + market('tick_size'), true),
      imBps: view.getUint16(base + market('im_bps'), true),
      mmBps: view.getUint16(base + market('mm_bps'), true),
      liqFeeBps: view.getUint16(base + market('liq_fee_bps'), true),
      enabled: data[base + market('enabled')] === 1,
    })
  }
  return {
    version: data[pool('version')],
    paused: data[pool('paused')] === 1,
    admin: pubkey(pool('admin')),
    phoenixTrader: pubkey(pool('phoenix_trader')),
    insurance: view.getBigInt64(pool('insurance'), true),
    totalCollateral: view.getBigInt64(pool('total_collateral'), true),
    protocolFees: view.getBigInt64(pool('protocol_fees'), true),
    phoenixCollateral: view.getBigInt64(pool('phoenix_collateral'), true),
    userCap: view.getBigUint64(pool('user_cap'), true),
    poolCap: view.getBigUint64(pool('pool_cap'), true),
    feeBps: view.getUint16(pool('fee_bps'), true),
    markets,
  }
}

const print = (value: unknown) =>
  console.log(JSON.stringify(value, (_, field) => (typeof field === 'bigint' ? field.toString() : field), 2))

async function main() {
  const send = process.argv.includes('--send')
  const [command, ...args] = process.argv.slice(2).filter((arg) => arg !== '--send')
  if (!command) throw new Error(USAGE)
  const rpcUrl = env('RPC_URL')
  const rpc = createSolanaRpc(rpcUrl)
  const keys = await poolKeys()

  if (command === 'status' && args.length === 0) {
    const { value } = await rpc.getAccountInfo(keys.pool, { encoding: 'base64' }).send()
    print({ ...keys, state: value ? decodePool(Buffer.from(value.data[0], 'base64')) : 'not initialized' })
    return
  }

  const keypair = new Uint8Array(JSON.parse(readFileSync(env('KEYPAIR'), 'utf8')) as number[])
  const signer = await createKeyPairSignerFromBytes(keypair)
  const instructions: Instruction[] = []
  if (command === 'init' && args.length === 0) {
    instructions.push(
      await createAta(signer, keys.pool, USDC_MINT),
      await createAta(signer, keys.pool, CANONICAL_MINT),
      initPool(signer, keys, USER_CAP, POOL_CAP),
      ...MARKETS.map((market) => addMarket(signer, keys, market)),
      setPaused(signer, keys, true),
    )
  } else if (command === 'fee' && args.length === 1) {
    instructions.push(setProtocolFee(signer, keys, bps(args[0] ?? '')))
  } else if (command === 'caps' && args.length === 2) {
    instructions.push(setCaps(signer, keys, usdcAtoms(args[0] ?? ''), usdcAtoms(args[1] ?? '')))
  } else if ((command === 'pause' || command === 'unpause') && args.length === 0) {
    instructions.push(setPaused(signer, keys, command === 'pause'))
  } else if (command === 'fund-insurance' && args.length === 1) {
    instructions.push(await fundInsurance(signer, keys, await loadPhoenixTail(), usdcAtoms(args[0] ?? '')))
  } else {
    throw new Error(USAGE)
  }

  const { value: blockhash } = await rpc.getLatestBlockhash().send()
  const message = pipe(
    createTransactionMessage({ version: 1 }),
    (tx) => setTransactionMessageFeePayerSigner(signer, tx),
    (tx) => setTransactionMessageLifetimeUsingBlockhash(blockhash, tx),
    (tx) =>
      setTransactionMessageConfig(
        { computeUnitLimit: 1_400_000, loadedAccountsDataSizeLimit: 64 * 1024 * 1024, priorityFeeLamports: 50_000n },
        tx,
      ),
    (tx) => appendTransactionMessageInstructions(instructions, tx),
  )
  const transaction = await signTransactionMessageWithSigners(message)
  console.log(`signer ${signer.address}`)
  if (!send) {
    const { value } = await rpc
      .simulateTransaction(getBase64EncodedWireTransaction(transaction), {
        encoding: 'base64',
        sigVerify: true,
        accounts: { addresses: [keys.pool], encoding: 'base64' },
      })
      .send()
    const pool = value.accounts?.[0]
    print({
      simulated: true,
      err: value.err,
      unitsConsumed: value.unitsConsumed,
      logs: value.logs,
      poolAfter: pool ? decodePool(Buffer.from(pool.data[0], 'base64')) : null,
    })
    if (value.err) process.exit(1)
    return
  }
  assertIsSendableTransaction(transaction)
  assertIsTransactionWithBlockhashLifetime(transaction)
  console.log(`sending ${getSignatureFromTransaction(transaction)} (check it on an explorer before retrying)`)
  const rpcSubscriptions = createSolanaRpcSubscriptions(process.env.WS_URL ?? rpcUrl.replace(/^http/, 'ws'))
  await sendAndConfirmTransactionFactory({ rpc, rpcSubscriptions })(transaction, { commitment: 'confirmed' })
  console.log('confirmed')
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
