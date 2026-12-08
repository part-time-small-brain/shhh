import {
  AccountRole,
  type Address,
  address,
  type Blockhash,
  compileTransaction,
  createNoopSigner,
  decompileTransactionConfig,
  getBase16Decoder,
  getBase58Decoder,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  getU16Decoder,
  getU64Decoder,
  getU64Encoder,
  type Instruction,
  type ReadonlyUint8Array,
  type TransactionSigner,
} from '@solana/kit'
import { ata, createAta, lockCloseAuthority, USDC_MINT } from './instructions.ts'
import { poolTransaction, TRANSACTION_CONFIG } from './transaction.ts'

export const CASH_MINT = address('CASHx9KJUStyftLFWGvEVf59SGeG9sh5FfcnZMVPCASH')
const WORLD_LANDER = address('LanderCPY8SMqLtqft8QHJSWe1efUTo8BSsqyGM6jXA')
const DFLOW_PROGRAM = address('DF1ow4tspfHX9JwWJsAb9epbkA8hmpSEAtxXy1V27QBH')
const JUPITER_PROGRAM = address('JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4')
export const TOKEN_2022_PROGRAM = address('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb')
const TOKEN_PROGRAM = address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')
const SWAP_PARAMS_TAIL: Record<string, number> = { f8c69e91e17587c8: 12, '414b3f4ceb5b5b88': 13 }
const CLOSE_EMPTY_TOKEN_ACCOUNT = 'e84b8c88fa4ee0bc'
const ROUTE_V2 = 'bb64facc31c4af14'
const MAX_SWAP_LOSS_BPS = 100n
export const MAX_TRADE_SLIPPAGE_BPS = 500n
// USDC atoms
export const SWAP_FEE = 10_000n
export const SMALLEST_SWAP = 2n * SWAP_FEE + 1n
const TRANSFER_CHECKED = 12
const USDC_DECIMALS = 6

export type WorldRequest = { alias: Address; inputMint: Address; outputMint: Address; amount: bigint }

export type WorldOrder = {
  inputMint: string
  outputMint: string
  inAmount: string
  outAmount: string
  minOutAmount: string
  executionMode: string
  transactionVersion: string
  transaction?: string
  initPredictionMarketCost?: number
  platformFee?: { amount: string; feeBps: number; mode: string } | null
}

type Read = { program: Address; accounts: Address[]; data: ReadonlyUint8Array }

function readV1(wire: Uint8Array) {
  let message
  try {
    message = getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(wire).messageBytes)
  } catch {
    return undefined
  }
  if (message.version !== 1) return undefined
  const instructions: Read[] = message.instructionHeaders.map((header, i) => ({
    program: message.staticAccounts[header.programAccountIndex]!,
    accounts: (message.instructionPayloads[i]?.instructionAccountIndices ?? []).map((index) => message.staticAccounts[index]!),
    data: message.instructionPayloads[i]?.instructionData ?? new Uint8Array(),
  }))
  return { message, instructions, signers: message.staticAccounts.slice(0, message.header.numSignerAccounts) }
}

const hex = (data: ReadonlyUint8Array) => getBase16Decoder().decode(data)
const discriminatorOf = (data: ReadonlyUint8Array) => hex(data.slice(0, 8))
const u64At = (data: ReadonlyUint8Array, offset: number) => getU64Decoder().decode(data, offset)
const u16At = (data: ReadonlyUint8Array, offset: number) => getU16Decoder().decode(data, offset)
const atoms = (value: string) => (/^\d{1,20}$/.test(value) ? BigInt(value) : -1n)
const minOut = (quoted: bigint, slippageBps: number) => (quoted * (10_000n - BigInt(slippageBps)) + 9_999n) / 10_000n
const sameSet = (a: readonly Address[], b: readonly Address[]) => a.length === b.length && b.every((account) => a.includes(account))

function signerRefusal(read: NonNullable<ReturnType<typeof readV1>>, sponsor: Address, others: Address[]): string | undefined {
  if (read.message.staticAccounts[0] !== sponsor) return 'the sponsor must be the fee payer'
  if (!sameSet(read.signers, [sponsor, ...others])) return `only the sponsor, ${others.length === 1 ? 'the private account' : "the private account and World's Lander"} may sign`
  return undefined
}

function configRefusal(read: NonNullable<ReturnType<typeof readV1>>, computeUnitLimitUpTo: boolean): string | undefined {
  const config = decompileTransactionConfig(read.message.configMask, read.message.configValues)
  const limit = config.computeUnitLimit ?? 0
  const limitOk = computeUnitLimitUpTo ? limit > 0 && limit <= TRANSACTION_CONFIG.computeUnitLimit : limit === TRANSACTION_CONFIG.computeUnitLimit
  const ok =
    Object.keys(config).length === 3 &&
    limitOk &&
    config.priorityFeeLamports === TRANSACTION_CONFIG.priorityFeeLamports &&
    config.loadedAccountsDataSizeLimit === TRANSACTION_CONFIG.loadedAccountsDataSizeLimit
  return ok ? undefined : 'use the app transaction policy'
}

export async function sponsorFeeAccounts(sponsor: Address) {
  return { cash: await ata(sponsor, CASH_MINT, TOKEN_2022_PROGRAM), usdc: await ata(sponsor, USDC_MINT) }
}

export const worldFee = (order: Pick<WorldOrder, 'platformFee'>) => (order.platformFee ? atoms(order.platformFee.amount) : 0n)

export function worldOrderRefusal(order: WorldOrder, request: WorldRequest, sponsor: Address, feeAccount: Address): string | undefined {
  if (order.inputMint !== request.inputMint || order.outputMint !== request.outputMint) return 'the order trades other tokens'
  if ((request.inputMint === CASH_MINT) === (request.outputMint === CASH_MINT)) return 'trade CASH for an outcome or an outcome for CASH'
  if (atoms(order.inAmount) !== request.amount) return 'the order spends another amount'
  if (order.executionMode !== 'sync' || order.transactionVersion !== 'v1') return 'only synchronous v1 orders'
  if (order.initPredictionMarketCost !== undefined) return 'the market is not initialized'
  const buying = request.inputMint === CASH_MINT
  const fee = order.platformFee
  if (fee && (fee.mode !== (buying ? 'inputMint' : 'outputMint') || worldFee(order) < 0n)) return 'the order takes its fee in another token'
  const least = atoms(order.minOutAmount)
  if (least <= 0n || least > atoms(order.outAmount)) return 'the order has no sane minimum received'
  if (least * 10_000n < atoms(order.outAmount) * (10_000n - MAX_TRADE_SLIPPAGE_BPS)) return 'the order allows too much slippage'
  const read = order.transaction ? readV1(new Uint8Array(getBase64Encoder().encode(order.transaction))) : undefined
  if (!read) return 'not a v1 transaction'
  const refusal = signerRefusal(read, sponsor, [request.alias, WORLD_LANDER]) ?? configRefusal(read, true)
  if (refusal) return refusal
  let swaps = 0
  for (const { program, accounts, data } of read.instructions) {
    const kind = discriminatorOf(data)
    if (program !== DFLOW_PROGRAM) return "only World's order router is sponsored"
    if (kind === CLOSE_EMPTY_TOKEN_ACCOUNT) {
      if (accounts[1] !== request.alias || accounts[2] !== sponsor) return "an emptied account's rent must go back to the sponsor"
      continue
    }
    const tailLength = SWAP_PARAMS_TAIL[kind]
    if (!tailLength) return 'this router instruction is not sponsored'
    swaps += 1
    const [, , , owner, , , , , , from, to, payer, lander, authority] = accounts
    if (owner !== request.alias || authority !== request.alias) return 'the private account must own the swap'
    if (from !== request.inputMint || to !== request.outputMint) return 'the swap trades other tokens'
    if (payer !== sponsor || lander !== WORLD_LANDER) return 'only the sponsor may pay for the swap, and only World may land it'
    if (fee && !accounts.includes(feeAccount)) return "the fee must go to the sponsor's CASH account"
    const tail = data.length - tailLength
    if (tail < 8 || u16At(data, tail + 10) !== 0) return 'the swap carries its own fee'
    if (minOut(u64At(data, tail), u16At(data, tail + 8)) < least) return 'the swap accepts less than the quoted minimum'
  }
  return swaps === 1 ? undefined : 'exactly one swap'
}

type CashSwap = { alias: Address; inputMint: Address; amount: bigint }

export async function cashSwapRefusal(wire: Uint8Array, sponsor: Address, { alias, inputMint, amount }: CashSwap): Promise<string | undefined> {
  if (inputMint !== USDC_MINT && inputMint !== CASH_MINT) return 'swap USDC for CASH or CASH for USDC'
  const read = readV1(wire)
  if (!read) return 'not a v1 transaction'
  const refusal = signerRefusal(read, sponsor, [alias]) ?? configRefusal(read, false)
  if (refusal) return refusal
  const [swap, fee, ...rest] = read.instructions
  if (!swap || !fee || rest.length) return 'only one swap and its fee'
  if (swap.program !== JUPITER_PROGRAM || discriminatorOf(swap.data) !== ROUTE_V2) return 'only a Jupiter route is sponsored'
  const usdc = { mint: USDC_MINT, account: await ata(alias, USDC_MINT) }
  const cash = { mint: CASH_MINT, account: await ata(alias, CASH_MINT, TOKEN_2022_PROGRAM) }
  const [from, to] = inputMint === USDC_MINT ? [usdc, cash] : [cash, usdc]
  const expected = [alias, from.account, to.account, from.mint, to.mint]
  if (expected.some((account, i) => swap.accounts[i] !== account) || swap.accounts[7] !== JUPITER_PROGRAM) {
    return "the swap must stay between the private account's own USDC and CASH accounts"
  }
  const expectedFee = await swapFee(alias, sponsor)
  const feeAccounts = fee.accounts.join()
  if (fee.program !== TOKEN_PROGRAM || feeAccounts !== expectedFee.accounts!.map((meta) => meta.address).join() || hex(fee.data) !== hex(expectedFee.data!)) {
    return `the swap must pay its ${SWAP_FEE} USDC atom fee to the sponsor, and nothing else`
  }
  const { data } = swap
  const swapped = inputMint === USDC_MINT ? amount - SWAP_FEE : amount
  if (amount <= SWAP_FEE || data.length < 30 || u64At(data, 8) !== swapped) return 'the swap spends another amount'
  if (u16At(data, 26) !== 0 || u16At(data, 28) !== 0) return 'the swap carries a fee'
  if (minOut(u64At(data, 16), u16At(data, 24)) < (swapped * (10_000n - MAX_SWAP_LOSS_BPS)) / 10_000n) {
    return `the swap may return less than ${10_000n - MAX_SWAP_LOSS_BPS} per 10,000 swapped`
  }
  return undefined
}

type JupiterInstruction = { programId: string; accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[]; data: string }

export type JupiterBuild = {
  inAmount: string
  outAmount: string
  otherAmountThreshold: string
  swapInstruction: JupiterInstruction
  cleanupInstruction: JupiterInstruction | null
  otherInstructions: JupiterInstruction[]
  tipInstruction: JupiterInstruction | null
  blockhashWithMetadata: { blockhash: number[]; lastValidBlockHeight: number }
}

async function payUsdc(alias: Address, sponsor: Address, amount: bigint): Promise<Instruction> {
  return {
    programAddress: TOKEN_PROGRAM,
    accounts: [
      { address: await ata(alias, USDC_MINT), role: AccountRole.WRITABLE },
      { address: USDC_MINT, role: AccountRole.READONLY },
      { address: (await sponsorFeeAccounts(sponsor)).usdc, role: AccountRole.WRITABLE },
      { address: alias, role: AccountRole.READONLY_SIGNER },
    ],
    data: new Uint8Array([TRANSFER_CHECKED, ...getU64Encoder().encode(amount), USDC_DECIMALS]),
  }
}

export const swapFee = (alias: Address, sponsor: Address) => payUsdc(alias, sponsor, SWAP_FEE)

// one rail deposit's worth of SOL for a private account, sold above the market price: below about $85 a SOL the sponsor never loses
export const GAS_LAMPORTS = 5_600_000n
export const GAS_PRICE = 500_000n
const SYSTEM_PROGRAM = address('11111111111111111111111111111111')
const SYSTEM_TRANSFER = 2

export async function buyGas(alias: TransactionSigner, sponsor: Address): Promise<Instruction[]> {
  const payer = createNoopSigner(sponsor)
  const payment = await payUsdc(alias.address, sponsor, GAS_PRICE)
  return [
    await createAta(payer, sponsor, USDC_MINT),
    { ...payment, accounts: payment.accounts!.map((meta) => (meta.address === alias.address ? { ...meta, signer: alias } : meta)) } as Instruction,
    {
      programAddress: SYSTEM_PROGRAM,
      accounts: [
        { address: sponsor, role: AccountRole.WRITABLE_SIGNER, signer: payer },
        { address: alias.address, role: AccountRole.WRITABLE },
      ],
      data: new Uint8Array([SYSTEM_TRANSFER, 0, 0, 0, ...getU64Encoder().encode(GAS_LAMPORTS)]),
    } as Instruction,
  ]
}

export function cashSwapTransaction(build: JupiterBuild, sponsor: Address, fee: Instruction) {
  const { swapInstruction, cleanupInstruction, tipInstruction } = build
  const jupiter = [swapInstruction, cleanupInstruction, ...build.otherInstructions, tipInstruction]
    .filter((instruction) => instruction !== null)
    .map(({ programId, accounts, data }): Instruction => ({
      programAddress: address(programId),
      accounts: accounts.map(({ pubkey, isSigner, isWritable }) => ({
        address: address(pubkey),
        role: isSigner ? (isWritable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER) : isWritable ? AccountRole.WRITABLE : AccountRole.READONLY,
      })),
      data: getBase64Encoder().encode(data),
    }))
  const lifetime = {
    blockhash: getBase58Decoder().decode(Uint8Array.from(build.blockhashWithMetadata.blockhash)) as Blockhash,
    lastValidBlockHeight: BigInt(build.blockhashWithMetadata.lastValidBlockHeight),
  }
  return compileTransaction(poolTransaction(createNoopSigner(sponsor), lifetime, [...jupiter, fee]))
}

export async function predictionsSetup(alias: TransactionSigner, sponsor: Address): Promise<Instruction[]> {
  const payer = createNoopSigner(sponsor)
  const usdc = await ata(alias.address, USDC_MINT)
  const cash = await ata(alias.address, CASH_MINT, TOKEN_2022_PROGRAM)
  return [
    await createAta(payer, alias.address, USDC_MINT),
    lockCloseAuthority(alias, usdc, usdc),
    await createAta(payer, alias.address, CASH_MINT, TOKEN_2022_PROGRAM),
    lockCloseAuthority(alias, cash, cash, TOKEN_2022_PROGRAM),
  ]
}
