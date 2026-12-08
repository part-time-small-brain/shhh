import { ata, CASH_MINT, lockCloseAuthority, poolTransaction, predictionsSetup, sponsorFeeAccounts, TOKEN_2022_PROGRAM, USDC_MINT } from '@shhh/sdk'
import {
  AccountRole,
  type Address,
  address,
  appendTransactionMessageInstructions,
  type Blockhash,
  compileTransaction,
  createKeyPairSignerFromPrivateKeyBytes,
  createNoopSigner,
  createTransactionMessage,
  getAddressEncoder,
  getBase64EncodedWireTransaction,
  getTransactionDecoder,
  getU16Encoder,
  getU64Encoder,
  type Instruction,
  partiallySignTransaction,
  pipe,
  setTransactionMessageConfig,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
} from '@solana/kit'
import { afterEach, describe, expect, it, vi } from 'vitest'
import build from '../../../testdata/jupiter-build.json' with { type: 'json' }
import { predictionsService } from './predictions.ts'
import { type Kora, Refused } from './sponsor.ts'
import type { Jupiter, Upstream, World } from './world.ts'

const aliasKey = await createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(32).fill(7))
const sponsor = address('CP3AjcHe7GKcnz3sfepqFDWByUiN8rWN6TC6GvUNT9Gp')
const alias = aliasKey.address
const stranger = address('9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM')
const YES = address('EXntTHNmsPq6PU24cMxgo4CzcAwxWA9VP4gpdpKbUDVk')
const NO = address('1KmckW7aiYqSgpnKNzrkXTR6GyXdYF1DmUurw96ncMs')
const WORLD_LANDER = address('LanderCPY8SMqLtqft8QHJSWe1efUTo8BSsqyGM6jXA')
const DFLOW = address('DF1ow4tspfHX9JwWJsAb9epbkA8hmpSEAtxXy1V27QBH')
const LIFETIME = { blockhash: '11111111111111111111111111111111' as Blockhash, lastValidBlockHeight: 0n }
const IP = '203.0.113.9'
const FEES = await sponsorFeeAccounts(sponsor)

function worldTransaction({ feeBps = 0, blockhash = '11111111111111111111111111111111', from = CASH_MINT as Address, to = YES as Address } = {}) {
  const readonly = (account: string) => ({ address: address(account), role: AccountRole.READONLY })
  const swap2: Instruction = {
    programAddress: DFLOW,
    accounts: [
      readonly('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'),
      readonly('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'),
      readonly('11111111111111111111111111111111'),
      { address: alias, role: AccountRole.READONLY_SIGNER },
      readonly('8xeaWCsJYxRoudEZGJWURdfrtFhLYZz9b4iHJnW5tb3d'),
      readonly(DFLOW),
      readonly(DFLOW),
      readonly('Sysvar1nstructions1111111111111111111111111'),
      readonly('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'),
      readonly(from),
      { address: to, role: AccountRole.WRITABLE },
      { address: sponsor, role: AccountRole.WRITABLE },
      { address: WORLD_LANDER, role: AccountRole.READONLY_SIGNER },
      { address: alias, role: AccountRole.READONLY_SIGNER },
      { address: FEES.cash, role: AccountRole.WRITABLE },
    ],
    data: new Uint8Array([65, 75, 63, 76, 235, 91, 91, 136, 0, 0, 0, 0, ...getU64Encoder().encode(1_414_801n), ...getU16Encoder().encode(500), ...getU16Encoder().encode(feeBps), 0]),
  }
  return getBase64EncodedWireTransaction(compileTransaction(pipe(
    createTransactionMessage({ version: 1 }),
    (m) => setTransactionMessageFeePayerSigner(createNoopSigner(sponsor), m),
    (m) => setTransactionMessageLifetimeUsingBlockhash({ ...LIFETIME, blockhash: blockhash as Blockhash }, m),
    (m) => setTransactionMessageConfig({ priorityFeeLamports: 50_000n, computeUnitLimit: 650_000, loadedAccountsDataSizeLimit: 64 * 1024 * 1024 }, m),
    (m) => appendTransactionMessageInstructions([swap2], m),
  )))
}

const worldOrder = (params: Record<string, string>, transaction = worldTransaction({ from: address(params.inputMint!), to: address(params.outputMint!) }), fee: string | null = '24550') => ({
  platformFee: fee && { amount: fee, feeBps: 245, mode: params.inputMint === CASH_MINT ? 'inputMint' : 'outputMint' },
  inputMint: params.inputMint,
  outputMint: params.outputMint,
  inAmount: params.amount,
  outAmount: '1414801',
  minOutAmount: '1344061',
  executionMode: 'sync',
  transactionVersion: 'v1',
  transaction,
})

async function signed(transaction: string) {
  const decoded = getTransactionDecoder().decode(Buffer.from(transaction, 'base64'))
  return alias in decoded.signatures ? getBase64EncodedWireTransaction(await partiallySignTransaction([aliasKey.keyPair], decoded)) : transaction
}

function tokenAccount(closeAuthority?: Address) {
  const data = new Uint8Array(165)
  if (closeAuthority) data.set([1, 0, 0, 0, ...getAddressEncoder().encode(closeAuthority)], 129)
  return data
}

const aliasUsdc = await ata(alias, USDC_MINT)
const aliasCash = await ata(alias, CASH_MINT, TOKEN_2022_PROGRAM)

function setup({ category = 'crypto', initialized = true, order = worldOrder, kora, usdc = tokenAccount(aliasUsdc), cash = tokenAccount(aliasCash), log, history = () => ({ status: 200, body: { candlesticks: [] } }), feeAccounts = true, held = 0n }: {
  feeAccounts?: boolean
  held?: bigint
  category?: string
  history?: (params: Record<string, string>) => Upstream
  initialized?: boolean
  order?: (params: Record<string, string>) => Record<string, unknown> | Upstream
  kora?: Kora
  usdc?: Uint8Array | null
  cash?: Uint8Array | null
  log?: (event: string, data: Record<string, unknown>) => void
} = {}) {
  const orders: Record<string, string>[] = []
  const landed: string[] = []
  const koraCalls: { method: string; transaction: unknown }[] = []
  const builds: Record<string, string>[] = []
  const logs: string[] = []
  const listed: Record<string, string>[] = []
  const charted: Record<string, string>[] = []
  const world: World = {
    candles: async (ticker, params) => (charted.push({ ticker, ...params }), history(params)),
    events: async (params) => (listed.push(params), { status: 200, body: { events: [{ ticker: 'A', category: params.category }, { ticker: 'B', category: 'politics' }] } }),
    market: async (mint) =>
      mint === YES || mint === NO
        ? { status: 200, body: { status: 'active', eventTicker: 'EV', accounts: { [CASH_MINT]: { yesMint: YES, noMint: NO, isInitialized: initialized } } } }
        : { status: 404, body: {} },
    event: async () => ({ status: 200, body: { category } }),
    positions: async (wallet) => (wallet === alias ? { status: 200, body: { positions: [{ outcomeMint: YES }], internal: 1 } } : { status: 500, body: { msg: 'down' } }),
    order: async (params) => {
      orders.push(params)
      const reply = order(params)
      return 'status' in reply && 'body' in reply ? (reply as Upstream) : { status: 200, body: reply }
    },
    land: async (transaction) => (landed.push(transaction), 'landed'),
  }
  const jupiter: Jupiter = { build: async (params) => (builds.push(params), { status: 200, body: structuredClone(build) }) }
  const fake: Kora = async (method, params) => {
    koraCalls.push({ method, transaction: params.transaction })
    return method === 'signTransaction' ? { signed_transaction: params.transaction } : { signature: 'sent' }
  }
  const accounts: Address[] = []
  const holding = new Uint8Array(165)
  new DataView(holding.buffer).setBigUint64(64, held, true)
  const aliasOutcomes = Promise.all([ata(alias, YES, TOKEN_2022_PROGRAM), ata(alias, NO, TOKEN_2022_PROGRAM)])
  const account = async (address: Address) => {
    accounts.push(address)
    if (address === aliasUsdc) return usdc
    if (address === aliasCash) return cash
    if ((address === FEES.cash || address === FEES.usdc) && feeAccounts) return tokenAccount()
    return (await aliasOutcomes).includes(address) ? holding : null
  }
  const service = predictionsService({ world, jupiter, kora: kora ?? fake, sponsor, account, log: (event, data) => {
    logs.push(event)
    log?.(event, data)
  } })
  return { service, listed, charted, orders, landed, koraCalls, builds, logs }
}

const buyQuery = (changes: Record<string, string> = {}) =>
  new URLSearchParams({ alias, inputMint: CASH_MINT, outputMint: YES, amount: '1000000', ...changes })

afterEach(() => vi.useRealTimers())

describe('predictions orders', () => {
  it('asks World for a sponsored v1 order with only the fields it allows, then co-signs that exact order once and hands it to Lander', async () => {
    const { service, orders, landed, koraCalls } = setup()
    const quoted = await service.order(buyQuery({ destinationWallet: stranger, payoutReceiver: stranger, outcomeAccountRentRecipient: stranger, platformFeeBps: '100' }), IP)
    expect(quoted.status).toBe(200)
    expect(orders).toEqual([{
      userPublicKey: alias,
      inputMint: CASH_MINT,
      outputMint: YES,
      amount: '1000000',
      transactionVersion: 'v1',
      sponsor,
      sponsorExec: 'false',
      outcomeAccountRentRecipient: sponsor,
      slippageBps: '500',
      prioritizationFeeLamports: '50000',
      dynamicComputeUnitLimit: 'true',
      platformFeeScale: '20',
      feeAccount: FEES.cash,
    }])
    const transaction = await signed(String(quoted.body.transaction))
    expect(await service.trade(transaction, IP)).toEqual({ status: 200, body: { signature: 'landed' } })
    expect(koraCalls).toEqual([{ method: 'signTransaction', transaction }])
    expect(landed).toEqual([transaction])
    const replay = await service.trade(transaction, IP)
    expect(replay.status).toBe(400)
    expect(koraCalls).toHaveLength(1)
  })

  it("does not spend a quote or the alias's limit on a transaction the alias didn't sign", async () => {
    const { service, koraCalls } = setup()
    const transaction = String((await service.order(buyQuery(), IP)).body.transaction)
    for (let i = 0; i < 11; i++) expect((await service.trade(transaction, IP)).body.error).toContain('has not signed')
    expect(koraCalls).toEqual([])
    expect((await service.trade(await signed(transaction), IP)).status).toBe(200)
  })

  it('co-signs a quote once when the same signed transaction arrives twice at once', async () => {
    const { service, koraCalls } = setup()
    const transaction = await signed(String((await service.order(buyQuery(), IP)).body.transaction))
    const replies = await Promise.all([service.trade(transaction, IP), service.trade(transaction, IP)])
    expect(replies.map((reply) => reply.status).sort()).toEqual([200, 400])
    expect(koraCalls).toHaveLength(1)
  })

  it.each<[string, Uint8Array | null, (Uint8Array | null)?]>([
    ['fine but its CASH account is missing', tokenAccount(aliasUsdc), null],
    ['fine but its CASH account is closable', tokenAccount(aliasUsdc), tokenAccount(alias)],
    ['missing', null],
    ['closable by the alias', tokenAccount()],
    ['closable by someone else', tokenAccount(stranger)],
  ])("refuses to quote while the alias's USDC account is %s, so sponsored rent can't be taken back", async (_, usdc, cash) => {
    const { service, orders, builds } = setup({ usdc, ...(cash !== undefined && { cash }) })
    expect((await service.order(buyQuery(), IP)).body.error).toContain('/predictions/setup')
    expect((await service.order(buyQuery({ inputMint: YES, outputMint: CASH_MINT }), IP)).body.error).toContain('/predictions/setup')
    expect((await service.swapQuote(new URLSearchParams({ alias, inputMint: CASH_MINT, amount: '50000000' }), IP)).body.error).toContain('/predictions/setup')
    expect(orders).toEqual([])
    expect(builds).toEqual([])
  })

  it('refuses to co-sign a World-shaped transaction it never quoted, or one quoted over 90 s ago', async () => {
    vi.useFakeTimers()
    const { service, koraCalls } = setup()
    expect((await service.trade(await signed(worldTransaction({ blockhash: 'GHtXQBsoZHVnNFa9YevAzFr17DJjgHXk3ycTKD5xD3Zi' })), IP)).body.error).toContain('not made here')
    const quoted = await service.order(buyQuery(), IP)
    vi.advanceTimersByTime(90_001)
    expect((await service.trade(await signed(String(quoted.body.transaction)), IP)).body.error).toContain('expired')
    expect(koraCalls).toEqual([])
  })

  it('does not hand Lander a transaction Kora changed', async () => {
    const changing: Kora = async () => ({ signed_transaction: worldTransaction({ blockhash: 'GHtXQBsoZHVnNFa9YevAzFr17DJjgHXk3ycTKD5xD3Zi' }) })
    const { service, landed, logs } = setup({ kora: changing })
    const quoted = await service.order(buyQuery(), IP)
    expect((await service.trade(await signed(String(quoted.body.transaction)), IP)).status).toBe(502)
    expect(landed).toEqual([])
    expect(logs).toEqual(['predictions-error'])
  })

  it('passes on a Kora refusal as 400 and gives the alias its slot back', async () => {
    const refusing: Kora = async () => {
      throw new Refused('kora refused: program not allowed')
    }
    const { service } = setup({ kora: refusing })
    for (let i = 0; i < 11; i++) {
      const quoted = await service.order(buyQuery(), IP)
      expect((await service.trade(await signed(String(quoted.body.transaction)), `198.51.100.${i}`)).body.error).toContain('program not allowed')
    }
  })

  it('caps sponsored buys at 20 an hour per address, and never caps sells', async () => {
    vi.useFakeTimers()
    const { service } = setup()
    const tradeFrom = async (query: URLSearchParams) => service.trade(await signed(String((await service.order(query, '198.51.100.7')).body.transaction)), IP)
    for (let i = 0; i < 20; i++) {
      if (i === 10) vi.advanceTimersByTime(61_000)
      expect((await tradeFrom(buyQuery())).status).toBe(200)
    }
    vi.advanceTimersByTime(61_000)
    expect((await tradeFrom(buyQuery())).status).toBe(429)
    expect((await tradeFrom(buyQuery({ inputMint: NO, outputMint: CASH_MINT }))).status).toBe(200)
  })

  it('caps sponsored buys at 100 an hour across every address, so rent for new outcome accounts is bounded', async () => {
    vi.useFakeTimers()
    const { service } = setup()
    const buyFrom = async (ip: string) =>
      service.trade(await signed(String((await service.order(buyQuery(), '198.51.100.7')).body.transaction)), ip)
    for (let i = 0; i < 100; i++) {
      if (i % 10 === 0) vi.advanceTimersByTime(61_000)
      expect((await buyFrom(`203.0.113.${Math.floor(i / 20)}`)).status).toBe(200)
    }
    vi.advanceTimersByTime(61_000)
    expect((await buyFrom('203.0.113.99')).status).toBe(503)
  })

  it.each<[string, Parameters<typeof setup>[0], URLSearchParams, string]>([
    ['a mint World does not know', {}, buyQuery({ outputMint: stranger }), 'not a World outcome'],
    ['USDC for an outcome', {}, buyQuery({ inputMint: USDC_MINT }), 'CASH for an outcome'],
    ['an outcome for USDC', {}, buyQuery({ inputMint: YES, outputMint: USDC_MINT }), 'CASH for an outcome'],
    ['a politics market', { category: 'politics' }, buyQuery(), 'not offered here'],
    ['an uninitialized market', { initialized: false }, buyQuery(), 'not open'],
    ['a zero amount', {}, buyQuery({ amount: '0' }), 'whole amount'],
    ['a fractional amount', {}, buyQuery({ amount: '1.5' }), 'whole amount'],
    ['an amount over u64', {}, buyQuery({ amount: '18446744073709551616' }), 'whole amount'],
    ['a bad alias', {}, buyQuery({ alias: 'not-an-address' }), 'whole amount'],
  ])('refuses %s before asking World', async (_, options, query, reason) => {
    const { service, orders } = setup(options)
    const reply = await service.order(query, IP)
    expect(reply.status).toBe(400)
    expect(String(reply.body.error)).toContain(reason)
    expect(orders).toEqual([])
  })

  it('still lets the alias sell an outcome from a market it would not offer today', async () => {
    const { service } = setup({ category: 'politics', initialized: false })
    expect((await service.order(buyQuery({ inputMint: NO, outputMint: CASH_MINT }), IP)).status).toBe(200)
  })

  it("refuses World's order when its transaction breaks the sponsor policy, and never co-signs it later", async () => {
    const { service, koraCalls, logs } = setup({ order: (params) => worldOrder(params, worldTransaction({ feeBps: 25 })) })
    const reply = await service.order(buyQuery(), IP)
    expect(reply.status).toBe(502)
    expect(String(reply.body.error)).toContain('its own fee')
    expect(logs).toEqual(['predictions-order-refused'])
    expect((await service.trade(await signed(worldTransaction({ feeBps: 25 })), IP)).status).toBe(400)
    expect(koraCalls).toEqual([])
  })

  it('raises the fee scale once for an order whose fee would not pay its transaction, so every order pays at least $0.01', async () => {
    const { service, orders } = setup({ order: (params) => worldOrder(params, undefined, String(Math.floor((4613 * Number(params.platformFeeScale)) / 20))) })
    expect((await service.order(buyQuery(), IP)).status).toBe(200)
    expect(orders.map((params) => params.platformFeeScale)).toEqual(['20', '45'])
  })

  it('never raises the fee on a sale of the whole holding, and counts small ones against the buy caps', async () => {
    vi.useFakeTimers()
    const scaled = (params: Record<string, string>) => worldOrder(params, undefined, String(Math.floor((250 * Number(params.platformFeeScale)) / 20)))
    const { service, orders } = setup({ order: scaled, held: 1_000_000n })
    const sellAll = buyQuery({ inputMint: YES, outputMint: CASH_MINT })
    const quoted = await service.order(sellAll, IP)
    expect(quoted.body.platformFee).toMatchObject({ amount: '250' })
    expect(orders.map((params) => params.platformFeeScale)).toEqual(['20'])
    expect((await service.trade(await signed(String(quoted.body.transaction)), IP)).status).toBe(200)
    for (let i = 1; i < 20; i++) {
      if (i % 10 === 0) vi.advanceTimersByTime(61_000)
      expect((await service.trade(await signed(String((await service.order(sellAll, '198.51.100.7')).body.transaction)), IP)).status).toBe(200)
    }
    vi.advanceTimersByTime(61_000)
    expect((await service.trade(await signed(String((await service.order(sellAll, '198.51.100.7')).body.transaction)), IP)).status).toBe(429)
  })

  it('refuses an order too small to pay $0.01 even at the highest scale, unless it sells the whole position', async () => {
    const tiny = (params: Record<string, string>) => worldOrder(params, undefined, '100')
    const sell = buyQuery({ inputMint: YES, outputMint: CASH_MINT })
    const { service, koraCalls } = setup({ order: tiny, held: 1_000_000n })
    expect((await service.order(buyQuery(), IP)).body.error).toContain('too small to pay its $0.01 fee')
    expect((await service.order(buyQuery({ inputMint: YES, outputMint: CASH_MINT, amount: '999999' }), IP)).body.error).toContain('too small')
    expect((await service.order(sell, IP)).status).toBe(200)
    expect((await setup({ order: (params) => worldOrder(params, undefined, null), held: 1_000_000n }).service.order(sell, IP)).status).toBe(200)
    expect((await setup({ order: (params) => worldOrder(params, undefined, null) }).service.order(buyQuery(), IP)).body.error).toContain('too small')
    expect(koraCalls).toEqual([])
  })

  it("refuses to quote anything until the sponsor's fee accounts exist, without asking World or Jupiter", async () => {
    const { service, orders, builds, logs } = setup({ feeAccounts: false })
    expect((await service.order(buyQuery(), IP)).status).toBe(503)
    expect((await service.swapQuote(new URLSearchParams({ alias, inputMint: CASH_MINT, amount: '50000000' }), IP)).status).toBe(503)
    expect(orders).toEqual([])
    expect(builds).toEqual([])
    expect(logs).toContain('predictions-fee-accounts-missing')
  })

  it("passes World's own refusal through as 400", async () => {
    const { service } = setup({ order: () => ({ status: 400, body: { code: 'route_not_found', msg: 'Route not found' } }) })
    expect(await service.order(buyQuery(), IP)).toEqual({ status: 400, body: { error: 'Route not found', code: 'route_not_found' } })
  })

  it('limits each address to 30 requests a minute across every predictions route', async () => {
    const { service } = setup()
    for (let i = 0; i < 30; i++) expect((await service.events(new URLSearchParams({ category: 'crypto' }), IP)).status).toBe(200)
    expect((await service.order(buyQuery(), IP)).status).toBe(429)
    expect((await service.order(buyQuery(), '198.51.100.1')).status).toBe(200)
  })
})

describe('predictions positions', () => {
  it('asks World only for an address and passes on nothing but its positions', async () => {
    const { service } = setup()
    expect((await service.positions(new URLSearchParams({ alias }), IP)).body).toEqual({ positions: [{ outcomeMint: YES }] })
    expect((await service.positions(new URLSearchParams({ alias: '../events' }), IP)).status).toBe(400)
    expect(await service.positions(new URLSearchParams({ alias: stranger }), IP)).toEqual({ status: 502, body: { error: 'World positions unavailable' } })
  })
})

describe('predictions logs', () => {
  it('says which program Kora refused without naming any account', async () => {
    const logged: unknown[] = []
    const kora: Kora = async () => {
      throw new Refused(`kora refused: Program ${DFLOW} is not allowed for ${alias}`)
    }
    const { service } = setup({ kora, log: (_, data) => logged.push(data) })
    await service.trade(await signed(String((await service.order(buyQuery(), IP)).body.transaction)), IP)
    expect(logged).toEqual([{ reason: `kora refused: Program ${DFLOW} is not allowed for …` }])
  })
})

describe('predictions events', () => {
  it('asks World once per 20 s however many visitors look at the same list', async () => {
    vi.useFakeTimers()
    const { service, listed } = setup()
    const look = () => service.events(new URLSearchParams({ category: 'crypto', limit: '40' }), IP)
    expect(await look()).toEqual(await look())
    expect(listed).toHaveLength(1)
    vi.advanceTimersByTime(20_001)
    await look()
    expect(listed).toHaveLength(2)
  })

  it('lists only active events of an offered category, dropping anything World sends outside it', async () => {
    const { service } = setup()
    expect((await service.events(new URLSearchParams({ category: 'crypto' }), IP)).body.events).toEqual([{ ticker: 'A', category: 'crypto' }])
    for (const category of ['politics', '']) {
      expect((await service.events(new URLSearchParams({ category }), IP)).status).toBe(400)
    }
  })
})

describe('predictions candles', () => {
  const candle = (ts: number, close: number) => ({ ts, open: 0.1, high: 0.9, low: 0.1, close })
  const look = (service: ReturnType<typeof setup>['service'], ticker: string) => service.candles(new URLSearchParams({ ticker }), IP)

  it("refuses anything but a market ticker before asking World, so no path reaches World's API", async () => {
    const { service, charted } = setup()
    for (const ticker of ['', 'ab', 'KX', '../events', 'KX/../../positions', 'KX%2F', 'kxbtc-1', `K${'X'.repeat(81)}`, '-KX']) {
      expect((await look(service, ticker)).status, ticker).toBe(400)
    }
    expect(charted).toEqual([])
  })

  it('sends only time and close, asks World once a minute per market, and falls back to minutes for a market younger than two hours', async () => {
    vi.useFakeTimers()
    const { service, charted } = setup({
      history: ({ periodInterval }) => ({ status: 200, body: { candlesticks: periodInterval === '60' ? [candle(1, 0.4)] : [candle(1, 0.4), { ts: 61, close: '0.5' }, candle(121, 0.55)], cursor: 'x' } }),
    })
    expect(await look(service, 'WXBTC5M-26DEC071900-5')).toEqual({ status: 200, body: { points: [[1, 0.4], [121, 0.55]] } })
    expect(charted.map(({ periodInterval, startTs, endTs }) => [periodInterval, Number(endTs) - Number(startTs)])).toEqual([['60', 7 * 86_400], ['1', 86_400]])
    await look(service, 'WXBTC5M-26DEC071900-5')
    expect(charted).toHaveLength(2)
    vi.advanceTimersByTime(60_001)
    await look(service, 'WXBTC5M-26DEC071900-5')
    expect(charted).toHaveLength(4)
  })

  it('answers 502 when World fails and keeps asking rather than caching the failure', async () => {
    const { service, charted } = setup({ history: () => ({ status: 404, body: { msg: 'Not found' } }) })
    expect(await look(service, 'NOPE-X')).toEqual({ status: 502, body: { error: 'World history unavailable' } })
    expect((await look(service, 'NOPE-X')).status).toBe(502)
    expect(charted).toHaveLength(2)
  })
})

describe('predictions swap', () => {
  const quote = (service: ReturnType<typeof setup>['service'], amount = '50000000') =>
    service.swapQuote(new URLSearchParams({ alias, inputMint: CASH_MINT, amount }), IP)

  it("builds Jupiter's CASH to USDC route with the alias as taker and the sponsor as payer, then sends that exact swap once", async () => {
    const { service, builds, koraCalls } = setup()
    const quoted = await quote(service)
    expect(quoted.body).toMatchObject({ inAmount: '50000000', outAmount: '49978647', minOutAmount: '49728704', fee: '10000', lastValidBlockHeight: 456_521_992 })
    expect(builds).toEqual([{ inputMint: CASH_MINT, outputMint: USDC_MINT, amount: '50000000', taker: alias, payer: sponsor, slippageBps: '50', dexes: 'Whirlpool,Manifest' }])
    const transaction = await signed(String(quoted.body.transaction))
    expect(await service.swap(transaction, IP)).toEqual({ status: 200, body: { signature: 'sent' } })
    expect(koraCalls).toEqual([{ method: 'signAndSendTransaction', transaction }])
    expect((await service.swap(transaction, IP)).status).toBe(400)
    expect((await service.trade(await signed(String((await quote(service)).body.transaction)), IP)).body.error).toContain('not made here')
  })

  it('asks for USDC to CASH the same way, refuses a route that goes the other way, and any other token', async () => {
    const { service, builds } = setup()
    const reply = await service.swapQuote(new URLSearchParams({ alias, inputMint: USDC_MINT, amount: '50000000' }), IP)
    expect(builds[0]).toMatchObject({ inputMint: USDC_MINT, outputMint: CASH_MINT, amount: '49990000' })
    expect(String(reply.body.error)).toContain('own USDC and CASH accounts')
    expect((await service.swapQuote(new URLSearchParams({ alias, inputMint: YES, amount: '1' }), IP)).status).toBe(400)
  })

  it('sponsors at most 30 swaps an hour per address', async () => {
    vi.useFakeTimers()
    const { service } = setup()
    const swapOnce = async () => service.swap(await signed(String((await quote(service)).body.transaction)), IP)
    for (let i = 0; i < 30; i++) {
      if (i % 10 === 0) vi.advanceTimersByTime(61_000)
      expect((await swapOnce()).status).toBe(200)
    }
    vi.advanceTimersByTime(61_000)
    expect((await swapOnce()).body.error).toContain('too many swaps from this address')
  })

  it('refuses a swap too small to pay its $0.01 fee before asking Jupiter', async () => {
    const { service, builds } = setup()
    expect((await quote(service, '20000')).body.error).toContain('$0.01 fee')
    expect(builds).toEqual([])
  })

  it('refuses a Jupiter route that does not match the asked amount, and never records it', async () => {
    const { service, koraCalls } = setup()
    const reply = await quote(service, '40000000')
    expect(reply.status).toBe(502)
    expect(String(reply.body.error)).toContain('another amount')
    expect(koraCalls).toEqual([])
  })
})

describe('predictions setup', () => {
  const setupTransaction = async (instructions?: Instruction[]) =>
    signed(getBase64EncodedWireTransaction(compileTransaction(poolTransaction(
      createNoopSigner(sponsor),
      LIFETIME,
      instructions ?? (await predictionsSetup(createNoopSigner(alias), sponsor)),
    ))))

  it('caps sponsored USDC account set-ups at 20 an hour across every address', async () => {
    vi.useFakeTimers()
    const { service } = setup({ usdc: null })
    for (let i = 0; i < 20; i++) {
      if (i % 10 === 0) vi.advanceTimersByTime(61_000)
      expect((await service.setup(await setupTransaction(), `203.0.113.${Math.floor(i / 3)}`)).status).toBe(200)
    }
    expect((await service.setup(await setupTransaction(), '203.0.113.99')).status).toBe(503)
  })

  it("sponsors the alias's own USDC account locked against closing, three times an hour per address", async () => {
    const { service, koraCalls } = setup({ usdc: null })
    for (let i = 0; i < 3; i++) expect((await service.setup(await setupTransaction(), IP)).status).toBe(200)
    expect(koraCalls.map((call) => call.method)).toEqual(['signAndSendTransaction', 'signAndSendTransaction', 'signAndSendTransaction'])
    expect((await service.setup(await setupTransaction(), IP)).status).toBe(429)
  })

  it('refuses a USDC account the alias could close for the rent, one for someone else, an unsigned one, or one already locked', async () => {
    const { service, koraCalls } = setup({ usdc: tokenAccount() })
    const [create] = await predictionsSetup(createNoopSigner(alias), sponsor)
    const closable = [create!, lockCloseAuthority(createNoopSigner(alias), await ata(alias, USDC_MINT), alias)]
    const forStranger = await predictionsSetup(createNoopSigner(stranger), sponsor)
    for (const instructions of [closable, [create!], [...forStranger, ...(await predictionsSetup(createNoopSigner(alias), sponsor))]]) {
      expect((await service.setup(await setupTransaction(instructions), IP)).status).toBe(400)
    }
    expect((await service.setup('not a transaction', IP)).status).toBe(400)
    const unsigned = getBase64EncodedWireTransaction(compileTransaction(poolTransaction(createNoopSigner(sponsor), LIFETIME, await predictionsSetup(createNoopSigner(alias), sponsor))))
    expect((await service.setup(unsigned, IP)).body.error).toContain('has not signed')
    expect((await setup().service.setup(await setupTransaction(), IP)).body.error).toContain('already set up')
    expect(koraCalls).toEqual([])
  })

  it('gives the setup slot back when Kora refuses', async () => {
    const refusing: Kora = async () => {
      throw new Refused('kora refused: insufficient funds')
    }
    const { service } = setup({ kora: refusing, usdc: null })
    for (let i = 0; i < 4; i++) expect((await service.setup(await setupTransaction(), IP)).status).toBe(400)
  })
})
