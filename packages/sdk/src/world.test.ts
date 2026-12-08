import {
  AccountRole,
  type Address,
  address,
  appendTransactionMessageInstructions,
  type Blockhash,
  compileTransaction,
  createNoopSigner,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getTransactionEncoder,
  getU16Encoder,
  getU64Encoder,
  type Instruction,
  pipe,
  setTransactionMessageConfig,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
} from '@solana/kit'
import { describe, expect, it } from 'vitest'
import build from '../../../testdata/jupiter-build.json' with { type: 'json' }
import { USDC_MINT } from './instructions.ts'
import { ata } from './instructions.ts'
import { CASH_MINT, cashSwapRefusal, cashSwapTransaction, type JupiterBuild, SWAP_FEE, sponsorFeeAccounts, swapFee, type WorldOrder, worldOrderRefusal, type WorldRequest } from './world.ts'

const sponsor: Address = address('CP3AjcHe7GKcnz3sfepqFDWByUiN8rWN6TC6GvUNT9Gp')
const alias: Address = address('GmaDrppBC7P5ARKV8g3djiwP89vz1jLK23V2GBjuAEGB')
const main: Address = address('9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM')
const WORLD_LANDER = address('LanderCPY8SMqLtqft8QHJSWe1efUTo8BSsqyGM6jXA')
const OUTCOME = address('EXntTHNmsPq6PU24cMxgo4CzcAwxWA9VP4gpdpKbUDVk')
const DFLOW = address('DF1ow4tspfHX9JwWJsAb9epbkA8hmpSEAtxXy1V27QBH')
const SYSTEM = address('11111111111111111111111111111111')
const LIFETIME = { blockhash: '11111111111111111111111111111111' as Blockhash, lastValidBlockHeight: 0n }
const WORLD_CONFIG = { priorityFeeLamports: 50_000n, computeUnitLimit: 600_000, loadedAccountsDataSizeLimit: 64 * 1024 * 1024 }

const readonly = (account: Address) => ({ address: account, role: AccountRole.READONLY })
const signer = (account: Address) => ({ address: account, role: AccountRole.READONLY_SIGNER })

function router(discriminator: number[], accounts: NonNullable<Instruction['accounts']>, tail: number[] = []): Instruction {
  return { programAddress: DFLOW, accounts, data: new Uint8Array([...discriminator, 2, 0, 0, 0, 7, 7, 7, ...tail]) }
}

const FEE_ACCOUNT = (await sponsorFeeAccounts(sponsor)).cash
const fee = await swapFee(alias, sponsor)

type Swap = { authority?: Address; owner?: Address; quoted?: bigint; slippageBps?: number; feeBps?: number; from?: Address; to?: Address; payer?: Address; lander?: Address; route?: Address[] }

// account order of World's live swaps
function swap2({ authority = alias, owner = alias, quoted = 1_414_801n, slippageBps = 500, feeBps = 0, from = CASH_MINT, to = OUTCOME, payer = sponsor, lander = WORLD_LANDER, route = [FEE_ACCOUNT] }: Swap = {}): Instruction {
  return router([65, 75, 63, 76, 235, 91, 91, 136], [
    readonly(address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')),
    readonly(address('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')),
    readonly(SYSTEM),
    signer(owner),
    readonly(address('8xeaWCsJYxRoudEZGJWURdfrtFhLYZz9b4iHJnW5tb3d')),
    readonly(DFLOW),
    readonly(DFLOW),
    readonly(address('Sysvar1nstructions1111111111111111111111111')),
    readonly(address('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb')),
    readonly(from),
    { address: to, role: AccountRole.WRITABLE },
    { address: payer, role: AccountRole.WRITABLE },
    signer(lander),
    signer(authority),
    ...route.map((account) => ({ address: account, role: AccountRole.WRITABLE })),
  ], [...getU64Encoder().encode(quoted), ...getU16Encoder().encode(slippageBps), ...getU16Encoder().encode(feeBps), 0])
}

const PREDICT = address('prediCtPZCttYMvm2W3PtxmMxLmT1dtN7riU6Cxh6tM')
const userSettings = (discriminator: number[]) => ({ programAddress: PREDICT, accounts: [signer(alias)], data: new Uint8Array([...discriminator, 0]) })
const CREATE_USER_SETTINGS = [142, 100, 63, 254, 203, 50, 67, 97]
const UPDATE_USER_SETTINGS_V2 = [28, 203, 220, 103, 119, 152, 93, 114]
const FEE = { amount: '24550', feeBps: 245, mode: 'inputMint' }

function swap1(): Instruction {
  const { accounts, data } = swap2()
  return { programAddress: DFLOW, accounts: accounts!, data: new Uint8Array([248, 198, 158, 145, 225, 117, 135, 200, ...data!.slice(8, -1)]) }
}

const closeEmpty = (destination: Address) =>
  router([232, 75, 140, 136, 250, 78, 224, 188], [
    { address: OUTCOME, role: AccountRole.WRITABLE },
    signer(alias),
    { address: destination, role: AccountRole.WRITABLE },
    readonly(SYSTEM),
    signer(WORLD_LANDER),
  ])

function worldTransaction(instructions: Instruction[], { feePayer = sponsor, config = WORLD_CONFIG } = {}) {
  return getBase64EncodedWireTransaction(compileTransaction(pipe(
    createTransactionMessage({ version: 1 }),
    (m) => setTransactionMessageFeePayerSigner(createNoopSigner(feePayer), m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(LIFETIME, m),
    (m) => setTransactionMessageConfig(config, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
  )))
}

const legacyTransaction = (instructions: Instruction[]) =>
  getBase64EncodedWireTransaction(compileTransaction(pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(createNoopSigner(sponsor), m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(LIFETIME, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
  )))

const buy: WorldRequest = { alias, inputMint: CASH_MINT, outputMint: OUTCOME, amount: 1_000_000n }
type Changes = { [K in keyof WorldOrder]?: WorldOrder[K] | undefined }
const order = (changes: Changes = {}) => ({
  inputMint: CASH_MINT,
  outputMint: OUTCOME,
  inAmount: '1000000',
  outAmount: '1414801',
  minOutAmount: '1344061',
  executionMode: 'sync',
  transactionVersion: 'v1',
  transaction: worldTransaction([swap2()]),
  platformFee: FEE,
  ...changes,
}) as WorldOrder
const refusal = (changes: Changes = {}, request: WorldRequest = buy, payer: Address = sponsor) => worldOrderRefusal(order(changes), request, payer, FEE_ACCOUNT)

describe('worldOrderRefusal', () => {
  it('accepts a World-built sponsored buy whose swap holds the quoted minimum and pays its fee in CASH to the sponsor, under World’s own compute limit', () => {
    expect(refusal()).toBeUndefined()
    expect(refusal({ transaction: worldTransaction([swap2(), closeEmpty(sponsor)]) })).toBeUndefined()
    expect(refusal({ transaction: worldTransaction([swap1()]) })).toBeUndefined()
    expect(refusal({ platformFee: null, transaction: worldTransaction([swap2({ route: [] })]) })).toBeUndefined()
  })

  it('accepts a sell that pays its fee out of the CASH it gets', () => {
    const sell = { ...buy, inputMint: OUTCOME, outputMint: CASH_MINT }
    const selling = { inputMint: OUTCOME, outputMint: CASH_MINT, platformFee: { ...FEE, mode: 'outputMint' }, transaction: worldTransaction([swap2({ from: OUTCOME, to: CASH_MINT })]) }
    expect(refusal(selling, sell)).toBeUndefined()
    expect(refusal({ ...selling, platformFee: FEE }, sell)).toContain('fee in another token')
  })

  it.each<[string, Changes, string]>([
    ['another output mint', { outputMint: USDC_MINT }, 'other tokens'],
    ['a bigger input than asked', { inAmount: '1000001' }, 'another amount'],
    ['an async order', { executionMode: 'async' }, 'synchronous'],
    ['a market the sponsor would initialize', { initPredictionMarketCost: 1_000_000 }, 'not initialized'],
    ['a fee taken in outcome tokens', { platformFee: { ...FEE, mode: 'outputMint' } }, 'fee in another token'],
    ['a fee paid to another account', { transaction: worldTransaction([swap2({ route: [main] })]) }, "sponsor's CASH account"],
    ['a swap of other tokens', { transaction: worldTransaction([swap2({ from: USDC_MINT })]) }, 'other tokens'],
    ['a swap into other tokens', { transaction: worldTransaction([swap2({ to: CASH_MINT })]) }, 'other tokens'],
    ['another payer', { transaction: worldTransaction([swap2({ payer: main })]) }, 'only the sponsor may pay'],
    ['Lander moved out of its slot', { transaction: worldTransaction([swap2({ lander: alias }), closeEmpty(sponsor)]) }, 'only World may land'],
    ['user settings created for the alias', { transaction: worldTransaction([userSettings(CREATE_USER_SETTINGS), swap2()]) }, 'order router'],
    ['a minimum above the quote', { minOutAmount: '1414802' }, 'minimum received'],
    ['a zero minimum', { minOutAmount: '0' }, 'minimum received'],
    ['more than 5% slippage', { minOutAmount: '1344060' }, 'too much slippage'],
    ['a malformed amount', { inAmount: '1e6' }, 'another amount'],
    ['no transaction', { transaction: undefined }, 'not a v1'],
    ['a v0 transaction', { transaction: legacyTransaction([swap2()]) }, 'not a v1'],
    ['the alias paying fees', { transaction: worldTransaction([swap2()], { feePayer: alias }) }, 'fee payer'],
    ['the main wallet co-signing', { transaction: worldTransaction([swap2(), { programAddress: DFLOW, accounts: [signer(main)] }]) }, 'may sign'],
    ['no Lander slot', { transaction: worldTransaction([router([65, 75, 63, 76, 235, 91, 91, 136], [readonly(SYSTEM), readonly(SYSTEM), readonly(SYSTEM), signer(alias)])]) }, 'may sign'],
    ['its own priority fee', { transaction: worldTransaction([swap2()], { config: { ...WORLD_CONFIG, priorityFeeLamports: 60_000n } }) }, 'transaction policy'],
    ['a heap size request', { transaction: worldTransaction([swap2()], { config: { ...WORLD_CONFIG, heapSize: 256 * 1024 } as typeof WORLD_CONFIG }) }, 'transaction policy'],
    ['a smaller loaded-data limit', { transaction: worldTransaction([swap2()], { config: { ...WORLD_CONFIG, loadedAccountsDataSizeLimit: 1024 } }) }, 'transaction policy'],
    ['a sponsor transfer', { transaction: worldTransaction([swap2(), { programAddress: SYSTEM, accounts: [{ address: sponsor, role: AccountRole.WRITABLE_SIGNER }], data: new Uint8Array([2, 0, 0, 0]) }]) }, 'order router'],
    ['a payout receiver set on the alias', { transaction: worldTransaction([userSettings(UPDATE_USER_SETTINGS_V2), swap2()]) }, 'order router'],
    ['a swap to another destination', { transaction: worldTransaction([router([168, 172, 24, 77, 197, 156, 135, 101], swap2().accounts!, [...swap2().data!.slice(-13, -1)])]) }, 'not sponsored'],
    ['a transfer to the sponsor', { transaction: worldTransaction([swap2(), router([155, 179, 130, 151, 196, 139, 253, 163], [signer(alias)])]) }, 'not sponsored'],
    ['a swap the sponsor executes', { transaction: worldTransaction([swap2({ authority: sponsor }), closeEmpty(sponsor)]) }, 'own the swap'],
    ['a swap Lander executes', { transaction: worldTransaction([swap2({ owner: WORLD_LANDER }), closeEmpty(sponsor)]) }, 'own the swap'],
    ['a looser minimum than quoted', { transaction: worldTransaction([swap2({ slippageBps: 501 })]) }, 'less than the quoted minimum'],
    ['a smaller quote than shown', { transaction: worldTransaction([swap2({ quoted: 1_414_800n })]) }, 'less than the quoted minimum'],
    ['a fee inside the swap', { transaction: worldTransaction([swap2({ feeBps: 1 })]) }, 'platform fee'],
    ['two swaps', { transaction: worldTransaction([swap2(), swap2()]) }, 'exactly one swap'],
    ['no swap', { transaction: worldTransaction([closeEmpty(sponsor)]) }, 'exactly one swap'],
    ['rent closed to the alias', { transaction: worldTransaction([swap2(), closeEmpty(alias)]) }, 'back to the sponsor'],
    ['rent closed to someone else', { transaction: worldTransaction([swap2(), closeEmpty(main)]) }, 'back to the sponsor'],
  ])('refuses %s', (_, changes, reason) => {
    expect(refusal(changes)).toContain(reason)
  })

  it('refuses a request that is not CASH against an outcome', () => {
    expect(refusal({ inputMint: USDC_MINT }, { ...buy, inputMint: USDC_MINT })).toContain('CASH for an outcome')
  })

  it('refuses the order for another alias or sponsor', () => {
    expect(refusal({}, { ...buy, alias: main })).toContain('may sign')
    expect(refusal({}, buy, main)).toContain('fee payer')
  })
})

describe('cashSwapRefusal', () => {
  const jupiter = build as JupiterBuild
  const wire = (changed: JupiterBuild = jupiter, payer: Address = sponsor, paid: Instruction = fee) =>
    new Uint8Array(getTransactionEncoder().encode(cashSwapTransaction(changed, payer, paid)))
  const withSwapData = (patch: (data: Buffer) => void) => {
    const changed = structuredClone(jupiter)
    const data = Buffer.from(changed.swapInstruction.data, 'base64')
    patch(data)
    changed.swapInstruction.data = data.toString('base64')
    return changed
  }

  it("accepts Jupiter's CASH to USDC route compiled under the app policy, paid by the sponsor, without Jupiter's USDC account set-up", async () => {
    expect(await cashSwapRefusal(wire(), sponsor, { alias, inputMint: CASH_MINT, amount: 50_000_000n })).toBeUndefined()
  })

  it("pays the sponsor's USDC account a flat fee from the alias's own USDC account after the swap, and refuses any other fee", async () => {
    expect(fee.accounts?.map((meta) => meta.address)).toEqual([await ata(alias, USDC_MINT), USDC_MINT, (await sponsorFeeAccounts(sponsor)).usdc, alias])
    const ask = { alias, inputMint: CASH_MINT, amount: 50_000_000n }
    const changed = (accounts: Address[], amount = SWAP_FEE): Instruction => ({ ...fee, accounts: fee.accounts!.map((meta, i) => ({ ...meta, address: accounts[i]! })), data: new Uint8Array([12, ...getU64Encoder().encode(amount), 6]) })
    const own = fee.accounts!.map((meta) => meta.address)
    const cases: [string, Instruction][] = [
      ['no fee', { programAddress: SYSTEM, accounts: [], data: new Uint8Array() }],
      ['a smaller fee', changed(own, SWAP_FEE - 1n)],
      ['a bigger fee', changed(own, SWAP_FEE + 1n)],
      ['a fee to the main wallet', changed([own[0]!, own[1]!, await ata(main, USDC_MINT), own[3]!])],
      ['a fee from the sponsor', changed([(await sponsorFeeAccounts(sponsor)).usdc, own[1]!, own[0]!, own[3]!])],
      ['a fee under Token-2022', { ...fee, programAddress: address('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb') }],
    ]
    for (const [name, paid] of cases) expect(await cashSwapRefusal(wire(jupiter, sponsor, paid), sponsor, ask), name).toContain('fee')
  })

  it.each<[string, () => JupiterBuild, string]>([
    ['a slippage above the cap', () => withSwapData((data) => data.writeUInt16LE(200, 24)), 'less than 9900'],
    ['a quote below the cap', () => withSwapData((data) => data.writeBigUInt64LE(49_000_000n, 16)), 'less than 9900'],
    ['a platform fee', () => withSwapData((data) => data.writeUInt16LE(1, 26)), 'fee'],
    ['a positive slippage fee', () => withSwapData((data) => data.writeUInt16LE(1, 28)), 'fee'],
    ['a payout to another USDC account', () => {
      const changed = structuredClone(jupiter)
      changed.swapInstruction.accounts[2]!.pubkey = '2foKAwvuvKfHjuVK6NjFG94cCTPCYWxbKRDjva9CtiJj'
      return changed
    }, 'own USDC and CASH accounts'],
    ['a separate destination account', () => {
      const changed = structuredClone(jupiter)
      changed.swapInstruction.accounts[7]!.pubkey = '2foKAwvuvKfHjuVK6NjFG94cCTPCYWxbKRDjva9CtiJj'
      return changed
    }, 'own USDC and CASH accounts'],
    ['a tip', () => ({ ...jupiter, tipInstruction: { programId: SYSTEM, accounts: [{ pubkey: sponsor, isSigner: true, isWritable: true }], data: 'AgAAAA==' } }), 'only one swap'],
    ['a cleanup instruction', () => ({ ...jupiter, cleanupInstruction: { ...jupiter.swapInstruction } }), 'only one swap'],
  ])('refuses %s', async (_, changed, reason) => {
    expect(await cashSwapRefusal(wire(changed()), sponsor, { alias, inputMint: CASH_MINT, amount: 50_000_000n })).toContain(reason)
  })

  it('takes the same route the other way only when asked to swap USDC, and no third token', async () => {
    const swapped = structuredClone(jupiter)
    const { accounts } = swapped.swapInstruction
    ;[accounts[1], accounts[2], accounts[3], accounts[4]] = [accounts[2]!, accounts[1]!, accounts[4]!, accounts[3]!]
    const ask = { alias, amount: 50_000_000n }
    expect(await cashSwapRefusal(wire(swapped), sponsor, { ...ask, amount: 50_000_000n + SWAP_FEE, inputMint: USDC_MINT })).toBeUndefined()
    expect(await cashSwapRefusal(wire(swapped), sponsor, { ...ask, inputMint: USDC_MINT })).toContain('another amount')
    expect(await cashSwapRefusal(wire(swapped), sponsor, { ...ask, inputMint: CASH_MINT })).toContain('own USDC and CASH accounts')
    expect(await cashSwapRefusal(wire(), sponsor, { ...ask, inputMint: OUTCOME })).toContain('swap USDC for CASH')
  })

  it('refuses another amount, alias, sponsor or transaction policy', async () => {
    expect(await cashSwapRefusal(wire(), sponsor, { alias, inputMint: CASH_MINT, amount: 40_000_000n })).toContain('another amount')
    expect(await cashSwapRefusal(wire(), sponsor, { alias: main, inputMint: CASH_MINT, amount: 50_000_000n })).toContain('may sign')
    expect(await cashSwapRefusal(wire(jupiter, main), sponsor, { alias, inputMint: CASH_MINT, amount: 50_000_000n })).toContain('fee payer')
    const altered = getTransactionEncoder().encode(compileTransaction(setTransactionMessageConfig({ computeUnitLimit: 600_000 }, pipe(
      createTransactionMessage({ version: 1 }),
      (m) => setTransactionMessageFeePayerSigner(createNoopSigner(sponsor), m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(LIFETIME, m),
      (m) => setTransactionMessageConfig({ priorityFeeLamports: 50_000n, loadedAccountsDataSizeLimit: 64 * 1024 * 1024 }, m),
      (m) => appendTransactionMessageInstructions([{ programAddress: SYSTEM, accounts: [signer(alias)] }], m),
    ))))
    expect(await cashSwapRefusal(new Uint8Array(altered), sponsor, { alias, inputMint: CASH_MINT, amount: 50_000_000n })).toContain('transaction policy')
  })
})
