import { createHash } from 'node:crypto'
import {
  ata,
  CASH_MINT,
  cashSwapRefusal,
  cashSwapTransaction,
  type JupiterBuild,
  poolTransaction,
  predictionsSetup,
  TRANSACTION_CONFIG,
  TOKEN_2022_PROGRAM,
  USDC_MINT,
  type WorldOrder,
  type WorldRequest,
  MAX_TRADE_SLIPPAGE_BPS,
  SMALLEST_SWAP,
  SWAP_FEE,
  sponsorFeeAccounts,
  swapFee,
  worldFee,
  worldOrderRefusal,
} from '@shhh/sdk'
import {
  type Address,
  type Blockhash,
  compileTransactionMessage,
  createNoopSigner,
  getAddressEncoder,
  getCompiledTransactionMessageDecoder,
  getCompiledTransactionMessageEncoder,
  getPublicKeyFromAddress,
  getTransactionDecoder,
  getTransactionEncoder,
  isAddress,
  type Transaction,
  verifySignature,
} from '@solana/kit'
import { addressBucket, type Kora, Refused, windowed } from './sponsor.ts'
import type { Jupiter, World } from './world.ts'

const CATEGORIES = new Set(['crypto', 'sports'])
const BUILT_TTL_MS = 90_000
const LISTING_MS = 20_000
const HISTORY_MS = 60_000
const TICKER = /^[A-Z0-9][A-Z0-9-]{2,80}$/
const SWAP_SLIPPAGE_BPS = '50'
// their programs are the ones kora-world.toml allows
const SWAP_VENUES = 'Whirlpool,Manifest'
const LIMITS = {
  perAddressPerMinute: 30,
  perAliasPerMinute: 10,
  buysPerAddressPerHour: 20,
  setupsPerAddressPerHour: 3,
  swapsPerAddressPerHour: 30,
  buysPerHour: 100,
  setupsPerHour: 20,
  swapsIntoCashPerHour: 200,
}
// World's fee is FEE_SCALE/1000 × p × (1 − p) per share, so about 1% at even odds
const FEE_SCALE = 20
const MAX_FEE_SCALE = 100
// CASH atoms: pays the sponsor back for a trade's network fee
const LEAST_FEE = 10_000n
const U64_MAX = 2n ** 64n - 1n
const TOKEN_AMOUNT_OFFSET = 64
const CLOSE_AUTHORITY_OFFSET = 129
const NEEDS_SETUP = 'set up the private account first (POST /predictions/setup)'
const NO_FEE_ACCOUNTS = "the sponsor's USDC and CASH fee accounts don't exist yet"

type Reply = { status: number; body: Record<string, unknown> }
type Built = { alias: Address; capped: boolean; intoCash?: boolean; expires: number; kind: 'trade' | 'swap' }
type Deps = {
  world: World
  jupiter: Jupiter
  kora: Kora
  sponsor: Address
  account: (address: Address) => Promise<Uint8Array | null>
  log: (event: string, data: Record<string, unknown>) => void
}

const refused = (error: string): Reply => ({ status: 400, body: { error } })
const TOO_MANY: Reply = { status: 429, body: { error: 'too many requests' } }

function amountOf(value: string | null): bigint | undefined {
  if (!value || !/^[1-9]\d{0,19}$/.test(value)) return undefined
  const amount = BigInt(value)
  return amount <= U64_MAX ? amount : undefined
}

function decoded(transaction: string): Transaction | undefined {
  try {
    return getTransactionDecoder().decode(Buffer.from(transaction, 'base64'))
  } catch {
    return undefined
  }
}

const messageKey = (transaction: Transaction) => createHash('sha256').update(new Uint8Array(transaction.messageBytes)).digest('hex')

async function signedBy(transaction: Transaction, signer: Address): Promise<boolean> {
  const signature = transaction.signatures[signer]
  return Boolean(signature) && verifySignature(await getPublicKeyFromAddress(signer), signature!, transaction.messageBytes)
}

// program ids stay, so the log says what to allow; every other address could be a user's
const withoutAccounts = (message: string) => message.replace(/(?<!program )\b[1-9A-HJ-NP-Za-km-z]{32,}\b/gi, '…').slice(0, 300)

export const orderParams = ({ alias, inputMint, outputMint, amount }: WorldRequest, sponsor: Address, feeAccount: Address, feeScale = FEE_SCALE) => ({
  userPublicKey: alias,
  inputMint,
  outputMint,
  amount: amount.toString(),
  transactionVersion: 'v1',
  sponsor,
  sponsorExec: 'false',
  outcomeAccountRentRecipient: sponsor,
  slippageBps: MAX_TRADE_SLIPPAGE_BPS.toString(),
  prioritizationFeeLamports: TRANSACTION_CONFIG.priorityFeeLamports.toString(),
  dynamicComputeUnitLimit: 'true',
  platformFeeScale: feeScale.toString(),
  feeAccount,
})

export const swapParams = (alias: Address, inputMint: Address, amount: bigint, sponsor: Address) => ({
  inputMint,
  outputMint: inputMint === USDC_MINT ? CASH_MINT : USDC_MINT,
  amount: amount.toString(),
  taker: alias,
  payer: sponsor,
  slippageBps: SWAP_SLIPPAGE_BPS,
  dexes: SWAP_VENUES,
})

export function predictionsService({ world, jupiter, kora, sponsor, account, log }: Deps) {
  const requests = windowed(LIMITS.perAddressPerMinute, 60_000)
  const aliases = windowed(LIMITS.perAliasPerMinute, 60_000)
  const buys = windowed(LIMITS.buysPerAddressPerHour, 3_600_000)
  const setups = windowed(LIMITS.setupsPerAddressPerHour, 3_600_000)
  const allBuys = windowed(LIMITS.buysPerHour, 3_600_000)
  const allSetups = windowed(LIMITS.setupsPerHour, 3_600_000)
  const swaps = windowed(LIMITS.swapsPerAddressPerHour, 3_600_000)
  const allIntoCash = windowed(LIMITS.swapsIntoCashPerHour, 3_600_000)
  const built = new Map<string, Built>()
  const listings = new Map<string, { expires: number; reply: Reply }>()
  const histories = new Map<string, { expires: number; reply: Reply }>()
  const feeAccounts = sponsorFeeAccounts(sponsor)
  let feesReady = false

  async function collectsFees(): Promise<boolean> {
    if (!feesReady) feesReady = (await Promise.all(Object.values(await feeAccounts).map(account))).every((data) => data !== null)
    if (!feesReady) log('predictions-fee-accounts-missing', {})
    return feesReady
  }

  async function holds(alias: Address, mint: Address): Promise<bigint> {
    const data = await account(await ata(alias, mint, TOKEN_2022_PROGRAM))
    return data ? Buffer.from(data).readBigUInt64LE(TOKEN_AMOUNT_OFFSET) : 0n
  }

  const admit = (ip: string) => {
    const bucket = addressBucket(ip)
    if (!requests.fits(bucket)) return false
    requests.add(bucket)
    return true
  }

  async function isSetUp(alias: Address): Promise<boolean> {
    const own = await Promise.all([ata(alias, USDC_MINT), ata(alias, CASH_MINT, TOKEN_2022_PROGRAM)])
    const locked = await Promise.all(
      own.map(async (tokenAccount) => {
        const data = await account(tokenAccount)
        const self = Buffer.from([1, 0, 0, 0, ...getAddressEncoder().encode(tokenAccount)])
        return data !== null && Buffer.from(data.subarray(CLOSE_AUTHORITY_OFFSET, CLOSE_AUTHORITY_OFFSET + self.length)).equals(self)
      }),
    )
    return locked.every(Boolean)
  }

  async function signed(alias: Address, send: () => Promise<string>, release: () => unknown): Promise<Reply> {
    if (!aliases.fits(alias)) return { status: 429, body: { error: 'too many requests for this account' } }
    aliases.add(alias)
    try {
      return { status: 200, body: { signature: await send() } }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      log(error instanceof Refused ? 'predictions-refused' : 'predictions-error', { reason: withoutAccounts(message) })
      if (!(error instanceof Refused)) return { status: 502, body: { error: 'sponsor unavailable' } }
      aliases.add(alias, -1)
      release()
      return { status: 400, body: { error: message } }
    }
  }

  async function quoted(transaction: string, kind: Built['kind'], ip: string, send: (signed: string) => Promise<string>): Promise<Reply> {
    if (!admit(ip)) return TOO_MANY
    const signedTransaction = decoded(transaction)
    const key = signedTransaction && messageKey(signedTransaction)
    const entry = key ? built.get(key) : undefined
    if (!key || entry?.kind !== kind || entry.expires <= Date.now()) return refused('this quote expired or was not made here: ask for a new one')
    if (!(await signedBy(signedTransaction!, entry.alias))) return refused('the private account has not signed this transaction')
    const bucket = addressBucket(ip)
    if (entry.capped && !buys.fits(bucket)) return { status: 429, body: { error: 'too many buys from this address' } }
    if (entry.capped && !allBuys.fits('all')) return { status: 503, body: { error: 'too many buys right now, try again later' } }
    if (kind === 'swap' && !swaps.fits(bucket)) return { status: 429, body: { error: 'too many swaps from this address' } }
    if (entry.intoCash && !allIntoCash.fits('all')) return { status: 503, body: { error: 'too many swaps right now, try again later' } }
    return signed(
      entry.alias,
      () => {
        if (kind === 'swap') swaps.add(bucket)
        if (entry.intoCash) allIntoCash.add('all')
        if (entry.capped) {
          buys.add(bucket)
          allBuys.add('all')
        }
        if (!built.delete(key)) throw new Refused('this quote was already used')
        return send(transaction)
      },
      () => {
        if (kind === 'swap') swaps.add(bucket, -1)
        if (entry.intoCash) allIntoCash.add('all', -1)
        if (!entry.capped) return
        buys.add(bucket, -1)
        allBuys.add('all', -1)
      },
    )
  }

  async function events(query: URLSearchParams, ip: string): Promise<Reply> {
    if (!admit(ip)) return TOO_MANY
    const category = query.get('category') ?? ''
    if (!CATEGORIES.has(category)) return refused(`category must be one of ${[...CATEGORIES].join(', ')}`)
    const params: Record<string, string> = { category, status: 'active', withNestedMarkets: 'true', sortBy: 'volume24h' }
    for (const key of ['limit', 'cursor', 'seriesTicker']) {
      const value = query.get(key)
      if (value) params[key] = value
    }
    const key = Object.keys(params).length === 5 && /^\d{1,2}$/.test(params.limit ?? '') ? `${category}:${params.limit}` : undefined
    const recent = key ? listings.get(key) : undefined
    if (recent && recent.expires > Date.now()) return recent.reply
    const { status, body } = await world.events(params)
    if (status !== 200 || !Array.isArray(body.events)) return { status: 502, body: { error: 'World events unavailable' } }
    const reply = { status: 200, body: { ...body, events: body.events.filter((event: { category?: unknown }) => event?.category === category) } }
    if (key) listings.set(key, { expires: Date.now() + LISTING_MS, reply })
    return reply
  }

  async function history(ticker: string, days: number, minutes: number): Promise<[number, number][] | undefined> {
    const end = Math.floor(Date.now() / 1000)
    const { status, body } = await world.candles(ticker, { startTs: String(end - days * 86_400), endTs: String(end), periodInterval: String(minutes) })
    if (status !== 200 || !Array.isArray(body.candlesticks)) return undefined
    return body.candlesticks.flatMap(({ ts, close }: { ts?: unknown; close?: unknown }) => (typeof ts === 'number' && typeof close === 'number' ? [[ts, close]] : []))
  }

  async function candles(query: URLSearchParams, ip: string): Promise<Reply> {
    if (!admit(ip)) return TOO_MANY
    const ticker = query.get('ticker') ?? ''
    if (!TICKER.test(ticker)) return refused('send a market ticker')
    const recent = histories.get(ticker)
    if (recent && recent.expires > Date.now()) return recent.reply
    const hourly = await history(ticker, 7, 60)
    const points = hourly && hourly.length < 2 ? ((await history(ticker, 1, 1)) ?? hourly) : hourly
    if (!points) return { status: 502, body: { error: 'World history unavailable' } }
    const reply = { status: 200, body: { points } }
    histories.set(ticker, { expires: Date.now() + HISTORY_MS, reply })
    return reply
  }

  async function positions(query: URLSearchParams, ip: string): Promise<Reply> {
    if (!admit(ip)) return TOO_MANY
    const alias = query.get('alias') ?? ''
    if (!isAddress(alias)) return refused('send alias')
    const { status, body } = await world.positions(alias)
    if (status !== 200 || !Array.isArray(body.positions)) return { status: 502, body: { error: 'World positions unavailable' } }
    return { status: 200, body: { positions: body.positions } }
  }

  async function order(query: URLSearchParams, ip: string): Promise<Reply> {
    if (!admit(ip)) return TOO_MANY
    const alias = query.get('alias') ?? ''
    const inputMint = query.get('inputMint') ?? ''
    const outputMint = query.get('outputMint') ?? ''
    const amount = amountOf(query.get('amount'))
    if (!isAddress(alias) || !isAddress(inputMint) || !isAddress(outputMint) || !amount) {
      return refused('send alias, inputMint, outputMint and a whole amount')
    }
    const buying = inputMint === CASH_MINT
    if (!buying && outputMint !== CASH_MINT) return refused('trade CASH for an outcome or an outcome for CASH')
    if (!(await collectsFees())) return { status: 503, body: { error: NO_FEE_ACCOUNTS } }
    if (!(await isSetUp(alias))) return refused(NEEDS_SETUP)
    const outcome = buying ? outputMint : inputMint
    const market = await world.market(outcome)
    const accounts = (market.body.accounts as Record<string, { yesMint?: string; noMint?: string; isInitialized?: boolean }> | undefined)?.[CASH_MINT]
    if (market.status !== 200 || !accounts || (accounts.yesMint !== outcome && accounts.noMint !== outcome)) return refused('not a World outcome token')
    if (buying) {
      if (market.body.status !== 'active' || !accounts.isInitialized) return refused('this market is not open')
      const event = await world.event(String(market.body.eventTicker))
      if (!CATEGORIES.has(String(event.body.category))) return refused('this market is not offered here')
    }
    const request = { alias, inputMint, outputMint, amount }
    const { cash: feeAccount } = await feeAccounts
    const sellsAll = !buying && (await holds(alias, inputMint)) === amount
    let { status, body } = await world.order(orderParams(request, sponsor, feeAccount))
    const charged = status === 200 ? worldFee(body as WorldOrder) : 0n
    if (!sellsAll && charged > 0n && charged < LEAST_FEE) {
      const scale = Math.min(MAX_FEE_SCALE, Math.ceil((FEE_SCALE * Number(LEAST_FEE)) / Number(charged)) + 1)
      ;({ status, body } = await world.order(orderParams(request, sponsor, feeAccount, scale)))
    }
    if (status === 400) return { status: 400, body: { error: String(body.msg ?? 'World refused the order'), code: body.code } }
    if (status !== 200) return { status: 502, body: { error: 'World orders unavailable' } }
    const worldOrder = body as WorldOrder
    const underFee = worldFee(worldOrder) < LEAST_FEE
    if (underFee && !sellsAll) return refused('this order is too small to pay its $0.01 fee: trade more, or sell the whole position')
    const refusal = worldOrderRefusal(worldOrder, request, sponsor, feeAccount)
    const transaction = !refusal && decoded(worldOrder.transaction!)
    if (!transaction) {
      log('predictions-order-refused', { error: refusal })
      return { status: 502, body: { error: `World built an order we will not sponsor: ${refusal}` } }
    }
    built.set(messageKey(transaction), { kind: 'trade', alias, capped: buying || underFee, expires: Date.now() + BUILT_TTL_MS })
    return { status: 200, body }
  }

  const trade = (transaction: string, ip: string) =>
    quoted(transaction, 'trade', ip, async (signedTransaction) => {
      const { signed_transaction: cosigned } = await kora('signTransaction', { transaction: signedTransaction })
      const returned = typeof cosigned === 'string' ? decoded(cosigned) : undefined
      if (!returned || messageKey(returned) !== messageKey(decoded(signedTransaction)!)) throw new Error('kora changed the transaction')
      return world.land(cosigned as string)
    })

  async function swapQuote(query: URLSearchParams, ip: string): Promise<Reply> {
    if (!admit(ip)) return TOO_MANY
    const alias = query.get('alias') ?? ''
    const amount = amountOf(query.get('amount'))
    const inputMint = query.get('inputMint')
    if (!isAddress(alias) || !amount || (inputMint !== USDC_MINT && inputMint !== CASH_MINT)) return refused('send alias, inputMint (USDC or CASH) and a whole amount')
    if (amount < SMALLEST_SWAP) return refused('swap more than $0.02: each swap pays a $0.01 fee')
    if (!(await collectsFees())) return { status: 503, body: { error: NO_FEE_ACCOUNTS } }
    if (!(await isSetUp(alias))) return refused(NEEDS_SETUP)
    const intoCash = inputMint === USDC_MINT
    const { status, body } = await jupiter.build(swapParams(alias, inputMint, intoCash ? amount - SWAP_FEE : amount, sponsor))
    if (status === 400) return refused(String(body.error ?? 'Jupiter refused the swap'))
    if (status !== 200) return { status: 502, body: { error: 'Jupiter swaps unavailable' } }
    const build = body as JupiterBuild
    const transaction = cashSwapTransaction(build, sponsor, await swapFee(alias, sponsor))
    const wire = new Uint8Array(getTransactionEncoder().encode(transaction))
    const refusal = await cashSwapRefusal(wire, sponsor, { alias, inputMint, amount })
    if (refusal) {
      log('predictions-swap-refused', { error: refusal })
      return { status: 502, body: { error: `Jupiter built a swap we will not sponsor: ${refusal}` } }
    }
    built.set(messageKey(transaction), { kind: 'swap', alias, capped: false, intoCash, expires: Date.now() + BUILT_TTL_MS })
    const afterFee = (atoms: string) => (intoCash ? BigInt(atoms) : BigInt(atoms) - SWAP_FEE).toString()
    return {
      status: 200,
      body: {
        transaction: Buffer.from(wire).toString('base64'),
        inAmount: amount.toString(),
        outAmount: afterFee(build.outAmount),
        minOutAmount: afterFee(build.otherAmountThreshold),
        fee: SWAP_FEE.toString(),
        lastValidBlockHeight: build.blockhashWithMetadata.lastValidBlockHeight,
      },
    }
  }

  const swap = (transaction: string, ip: string) => quoted(transaction, 'swap', ip, sendThroughKora)

  async function setup(transaction: string, ip: string): Promise<Reply> {
    if (!admit(ip)) return TOO_MANY
    const signedTransaction = decoded(transaction)
    let message
    try {
      message = getCompiledTransactionMessageDecoder().decode(signedTransaction!.messageBytes)
    } catch {
      return refused('not a valid transaction')
    }
    const alias = message.staticAccounts[1]
    const lifetime = { blockhash: message.lifetimeToken as Blockhash, lastValidBlockHeight: 0n }
    const expected = alias
      ? getCompiledTransactionMessageEncoder().encode(
          compileTransactionMessage(poolTransaction(createNoopSigner(sponsor), lifetime, await predictionsSetup(createNoopSigner(alias), sponsor))),
        )
      : new Uint8Array()
    if (!alias || !Buffer.from(expected).equals(Buffer.from(signedTransaction!.messageBytes))) {
      return refused("the sponsor only creates the private account's own USDC and CASH accounts, locked against closing")
    }
    if (!(await signedBy(signedTransaction!, alias))) return refused('the private account has not signed this transaction')
    if (await isSetUp(alias)) return refused("the private account is already set up")
    const bucket = addressBucket(ip)
    if (!setups.fits(bucket)) return { status: 429, body: { error: 'too many new accounts from this address' } }
    if (!allSetups.fits('all')) return { status: 503, body: { error: 'too many new accounts right now, try again later' } }
    return signed(
      alias,
      () => {
        setups.add(bucket)
        allSetups.add('all')
        return sendThroughKora(transaction)
      },
      () => {
        setups.add(bucket, -1)
        allSetups.add('all', -1)
      },
    )
  }

  async function sendThroughKora(transaction: string): Promise<string> {
    const { signature } = await kora('signAndSendTransaction', { transaction })
    if (typeof signature !== 'string') throw new Error('kora returned no signature')
    return signature
  }

  function prune() {
    for (const limit of [requests, aliases, buys, setups, swaps, allBuys, allSetups, allIntoCash]) limit.prune()
    const now = Date.now()
    for (const [key, entry] of built) if (entry.expires <= now) built.delete(key)
    for (const [ticker, entry] of histories) if (entry.expires <= now) histories.delete(ticker)
  }

  return { events, candles, positions, order, trade, swapQuote, swap, setup, prune }
}
