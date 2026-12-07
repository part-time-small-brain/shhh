import { createHash } from 'node:crypto'
import {
  CASH_MINT,
  cashOutRefusal,
  cashOutTransaction,
  type JupiterBuild,
  poolTransaction,
  predictionsSetup,
  TRANSACTION_CONFIG,
  USDC_MINT,
  type WorldOrder,
  worldOrderRefusal,
  type WorldRequest,
} from '@nameless/sdk'
import {
  type Address,
  type Blockhash,
  compileTransactionMessage,
  createNoopSigner,
  getCompiledTransactionMessageDecoder,
  getCompiledTransactionMessageEncoder,
  getTransactionDecoder,
  getTransactionEncoder,
  isAddress,
} from '@solana/kit'
import { addressBucket, type Kora, Refused, windowed } from './sponsor.ts'
import type { Jupiter, World } from './world.ts'

const CATEGORIES = new Set(['crypto', 'sports'])
const BUILT_TTL_MS = 90_000
const CASH_OUT_SLIPPAGE_BPS = '50'
const LIMITS = { perAddressPerMinute: 30, perAliasPerMinute: 10, buysPerAddressPerHour: 20, setupsPerAddressPerHour: 3 }
const U64_MAX = 2n ** 64n - 1n

type Reply = { status: number; body: Record<string, unknown> }
type Built = { alias: Address; expires: number } & ({ kind: 'trade'; order: WorldOrder; request: WorldRequest } | { kind: 'cash-out'; amount: bigint })
type Deps = { world: World; jupiter: Jupiter; kora: Kora; sponsor: Address; log: (event: string, data: Record<string, unknown>) => void }

const refused = (error: string): Reply => ({ status: 400, body: { error } })
const TOO_MANY: Reply = { status: 429, body: { error: 'too many requests' } }

function amountOf(value: string | null): bigint | undefined {
  if (!value || !/^[1-9]\d{0,19}$/.test(value)) return undefined
  const amount = BigInt(value)
  return amount <= U64_MAX ? amount : undefined
}

function messageBytes(transaction: string): Uint8Array {
  return new Uint8Array(getTransactionDecoder().decode(Buffer.from(transaction, 'base64')).messageBytes)
}

const messageKey = (transaction: string) => createHash('sha256').update(messageBytes(transaction)).digest('hex')

export function predictionsService({ world, jupiter, kora, sponsor, log }: Deps) {
  const requests = windowed(LIMITS.perAddressPerMinute, 60_000)
  const aliases = windowed(LIMITS.perAliasPerMinute, 60_000)
  const buys = windowed(LIMITS.buysPerAddressPerHour, 3_600_000)
  const setups = windowed(LIMITS.setupsPerAddressPerHour, 3_600_000)
  const built = new Map<string, Built>()

  const admit = (ip: string) => {
    const bucket = addressBucket(ip)
    if (!requests.fits(bucket)) return false
    requests.add(bucket)
    return true
  }

  const take = (transaction: string, kind: Built['kind']) => {
    let key
    try {
      key = messageKey(transaction)
    } catch {
      return undefined
    }
    const entry = built.get(key)
    built.delete(key)
    return entry?.kind === kind && entry.expires > Date.now() ? entry : undefined
  }

  async function signed(alias: Address, send: () => Promise<string>, release: () => unknown = () => {}): Promise<Reply> {
    if (!aliases.fits(alias)) return { status: 429, body: { error: 'too many requests for this account' } }
    aliases.add(alias)
    try {
      return { status: 200, body: { signature: await send() } }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      log(error instanceof Refused ? 'predictions-refused' : 'predictions-error', { error: message })
      if (!(error instanceof Refused)) return { status: 502, body: { error: 'sponsor unavailable' } }
      aliases.add(alias, -1)
      release()
      return { status: 400, body: { error: message } }
    }
  }

  async function events(query: URLSearchParams, ip: string): Promise<Reply> {
    if (!admit(ip)) return TOO_MANY
    const category = query.get('category') ?? ''
    if (!CATEGORIES.has(category)) return refused(`category must be one of ${[...CATEGORIES].join(', ')}`)
    const params: Record<string, string> = { category, status: 'active', withNestedMarkets: 'true' }
    for (const key of ['limit', 'cursor', 'seriesTicker']) {
      const value = query.get(key)
      if (value) params[key] = value
    }
    const { status, body } = await world.events(params)
    if (status !== 200 || !Array.isArray(body.events)) return { status: 502, body: { error: 'World events unavailable' } }
    return { status: 200, body: { ...body, events: body.events.filter((event: { category?: unknown }) => event?.category === category) } }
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
    const request: WorldRequest = { alias, inputMint, outputMint, amount }
    const buying = inputMint === USDC_MINT
    if (!buying && outputMint !== USDC_MINT) return refused('trade USDC for an outcome or an outcome for USDC')
    const outcome = buying ? outputMint : inputMint
    const market = await world.market(outcome)
    const accounts = (market.body.accounts as Record<string, { yesMint?: string; noMint?: string; isInitialized?: boolean }> | undefined)?.[CASH_MINT]
    if (market.status !== 200 || !accounts || (accounts.yesMint !== outcome && accounts.noMint !== outcome)) return refused('not a World outcome token')
    if (buying) {
      if (market.body.status !== 'active' || !accounts.isInitialized) return refused('this market is not open')
      const event = await world.event(String(market.body.eventTicker))
      if (!CATEGORIES.has(String(event.body.category))) return refused('this market is not offered here')
    }
    const { status, body } = await world.order({
      userPublicKey: alias,
      inputMint,
      outputMint,
      amount: amount.toString(),
      transactionVersion: 'v1',
      sponsor,
      sponsorExec: 'false',
      outcomeAccountRentRecipient: sponsor,
      prioritizationFeeLamports: TRANSACTION_CONFIG.priorityFeeLamports.toString(),
    })
    if (status === 400) return { status: 400, body: { error: String(body.msg ?? 'World refused the order'), code: body.code } }
    if (status !== 200) return { status: 502, body: { error: 'World orders unavailable' } }
    const worldOrder = body as WorldOrder
    const refusal = worldOrderRefusal(worldOrder, request, sponsor)
    if (refusal) {
      log('predictions-order-refused', { error: refusal })
      return { status: 502, body: { error: `World built an order we will not sponsor: ${refusal}` } }
    }
    built.set(messageKey(worldOrder.transaction!), { kind: 'trade', alias, order: worldOrder, request, expires: Date.now() + BUILT_TTL_MS })
    return { status: 200, body }
  }

  async function trade(transaction: string, ip: string): Promise<Reply> {
    if (!admit(ip)) return TOO_MANY
    const entry = take(transaction, 'trade')
    if (entry?.kind !== 'trade') return refused('this order expired or was not quoted here: ask for a new one')
    const refusal = worldOrderRefusal({ ...entry.order, transaction }, entry.request, sponsor)
    if (refusal) return refused(refusal)
    const bucket = addressBucket(ip)
    const buying = entry.request.inputMint === USDC_MINT
    if (buying && !buys.fits(bucket)) return { status: 429, body: { error: 'too many buys from this address' } }
    return signed(
      entry.alias,
      async () => {
        if (buying) buys.add(bucket)
        const { signed_transaction: cosigned } = await kora('signTransaction', { transaction })
        if (typeof cosigned !== 'string' || messageKey(cosigned) !== messageKey(transaction)) throw new Error('kora changed the transaction')
        return world.land(cosigned)
      },
      () => buying && buys.add(bucket, -1),
    )
  }

  async function cashOutQuote(query: URLSearchParams, ip: string): Promise<Reply> {
    if (!admit(ip)) return TOO_MANY
    const alias = query.get('alias') ?? ''
    const amount = amountOf(query.get('amount'))
    if (!isAddress(alias) || !amount) return refused('send alias and a whole CASH amount')
    const { status, body } = await jupiter.build({
      inputMint: CASH_MINT,
      outputMint: USDC_MINT,
      amount: amount.toString(),
      taker: alias,
      payer: sponsor,
      slippageBps: CASH_OUT_SLIPPAGE_BPS,
    })
    if (status === 400) return refused(String(body.error ?? 'Jupiter refused the swap'))
    if (status !== 200) return { status: 502, body: { error: 'Jupiter swaps unavailable' } }
    const build = body as JupiterBuild
    const wire = new Uint8Array(getTransactionEncoder().encode(cashOutTransaction(build, sponsor)))
    const refusal = await cashOutRefusal(wire, sponsor, alias, amount)
    if (refusal) {
      log('predictions-cash-out-refused', { error: refusal })
      return { status: 502, body: { error: `Jupiter built a swap we will not sponsor: ${refusal}` } }
    }
    const transaction = Buffer.from(wire).toString('base64')
    built.set(messageKey(transaction), { kind: 'cash-out', alias, amount, expires: Date.now() + BUILT_TTL_MS })
    return {
      status: 200,
      body: {
        transaction,
        inAmount: build.inAmount,
        outAmount: build.outAmount,
        minOutAmount: build.otherAmountThreshold,
        lastValidBlockHeight: build.blockhashWithMetadata.lastValidBlockHeight,
      },
    }
  }

  async function cashOut(transaction: string, ip: string): Promise<Reply> {
    if (!admit(ip)) return TOO_MANY
    const entry = take(transaction, 'cash-out')
    if (entry?.kind !== 'cash-out') return refused('this swap expired or was not built here: ask for a new one')
    const refusal = await cashOutRefusal(Buffer.from(transaction, 'base64'), sponsor, entry.alias, entry.amount)
    if (refusal) return refused(refusal)
    return signed(entry.alias, () => sendThroughKora(transaction))
  }

  async function setup(transaction: string, ip: string): Promise<Reply> {
    if (!admit(ip)) return TOO_MANY
    let message
    let bytes
    try {
      bytes = messageBytes(transaction)
      message = getCompiledTransactionMessageDecoder().decode(bytes)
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
    if (!alias || Buffer.compare(Buffer.from(expected), Buffer.from(bytes)) !== 0) {
      return refused("the sponsor only creates the private account's own USDC account, locked against closing")
    }
    const bucket = addressBucket(ip)
    if (!setups.fits(bucket)) return { status: 429, body: { error: 'too many new accounts from this address' } }
    return signed(
      alias,
      () => {
        setups.add(bucket)
        return sendThroughKora(transaction)
      },
      () => setups.add(bucket, -1),
    )
  }

  async function sendThroughKora(transaction: string): Promise<string> {
    const { signature } = await kora('signAndSendTransaction', { transaction })
    if (typeof signature !== 'string') throw new Error('kora returned no signature')
    return signature
  }

  function prune() {
    for (const limit of [requests, aliases, buys, setups]) limit.prune()
    const now = Date.now()
    for (const [key, entry] of built) if (entry.expires <= now) built.delete(key)
  }

  return { events, order, trade, cashOutQuote, cashOut, setup, prune }
}
