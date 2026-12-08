import { ata, CASH_MINT, cashSwapRefusal, poolTransaction, predictionsSetup, SMALLEST_SWAP, SWAP_FEE, sponsorFeeAccounts, TOKEN_2022_PROGRAM, USDC_MINT, type WorldOrder, worldFee, worldOrderRefusal } from '@shhh/sdk'
import {
  type Address,
  createNoopSigner,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getTransactionDecoder,
  partiallySignTransactionMessageWithSigners,
  type TransactionPartialSigner,
} from '@solana/kit'
import { aliasRpc, bytes, closesOnlyBy, confirmed, json, postTransaction, tokenAmount } from './chain.ts'
import type { Source } from './cover.ts'
import { SERVER_URL } from './config.ts'

const BALANCE_TRIES = 8
const BALANCE_RETRY_MS = 1_000

export type Category = 'crypto' | 'sports'
export type Side = 'yes' | 'no'

type Rules = { template: string; tokens: Record<string, { type: 'string'; value: string } | { type: 'timestamp'; value: number }> }

export type WorldMarket = {
  ticker: string
  title: string
  yesSubTitle: string
  noSubTitle: string
  yesBid?: string | null
  yesAsk?: string | null
  noBid?: string | null
  noAsk?: string | null
  rulesPrimary?: Rules
  rulesSecondary?: Rules
  closeTime: number
  status: string
  accounts: Record<string, { yesMint: Address; noMint: Address; isInitialized: boolean }>
}

export type WorldEvent = {
  ticker: string
  title: string
  subtitle: string
  volume: number
  settlementSources?: { name: string; url: string }[] | null
  markets?: WorldMarket[] | null
}

export type Bet = {
  marketTitle: string
  outcome: string
  outcomeMint: Address
  size: string
  costBasisUsd: string
  marketValueUsd?: string | null
  status: string
}

export type Offer = { pays: bigint; gets: bigint; atLeast: bigint; fee: bigint; route: 'trade' | 'swap'; transaction: string; lastValidBlockHeight: bigint }

type Quoted = Pick<WorldOrder, 'inAmount' | 'outAmount' | 'minOutAmount'> & { transaction: string; lastValidBlockHeight: number }

async function ask<T>(route: string, query: Record<string, string>): Promise<T> {
  const response = await fetch(`${SERVER_URL}/predictions/${route}?${new URLSearchParams(query)}`)
  const body = await json<T & { error?: string }>(response)
  if (!response.ok) throw new Error(body.error ?? `server answered ${response.status}`)
  return body
}

// World's router cancels a trade that would return less than its minimum
const SLIPPAGE_EXCEEDED = /"Custom":15001}|custom program error: 0x3a99\b/
export const PRICE_MOVED = 'The price moved too fast, so nothing was traded'
const describe = (message: string) => (SLIPPAGE_EXCEEDED.test(message) ? PRICE_MOVED : message)

async function send(route: string, transaction: string, lastValidBlockHeight: bigint): Promise<void> {
  await confirmed(await postTransaction(`/predictions/${route}`, transaction, describe), lastValidBlockHeight, describe)
}

export const tradable = (market: WorldMarket) => market.status === 'active' && market.accounts[CASH_MINT]?.isInitialized === true && chance(market) !== undefined

export function chance(market: WorldMarket): number | undefined {
  const quotes = [market.yesBid, market.yesAsk].flatMap((quote) => (quote ? [Number(quote)] : []))
  return quotes.length ? quotes.reduce((total, quote) => total + quote, 0) / quotes.length : undefined
}

export const localTime = (seconds: number) => new Date(seconds * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

export function rulesText({ rulesPrimary, rulesSecondary }: WorldMarket): string {
  const filled = ({ template, tokens }: Rules) =>
    template.replace(/\{(\w+)\}/g, (placeholder, key: string) => {
      const token = tokens[key]
      return token ? (token.type === 'timestamp' ? localTime(token.value) : token.value) : placeholder
    })
  return [rulesPrimary, rulesSecondary].flatMap((rules) => (rules ? [filled(rules)] : [])).join(' ')
}

export const percent = (probability: number) => (probability < 0.01 ? '<1%' : probability > 0.99 ? '>99%' : `${Math.round(probability * 100)}%`)

export function cents(price: string | null | undefined): string | undefined {
  const value = Number(price) * 100
  if (!price || !(value > 0 && value < 100)) return undefined
  return value < 1 ? '<1¢' : value > 99 ? '>99¢' : `${Math.round(value)}¢`
}

export async function openEvents(category: Category): Promise<{ event: WorldEvent; markets: WorldMarket[] }[]> {
  const { events } = await ask<{ events: WorldEvent[] }>('events', { category, limit: '40' })
  return events
    .map((event) => ({ event, markets: (event.markets ?? []).filter(tradable).sort((one, other) => chance(other)! - chance(one)!) }))
    .filter(({ markets }) => markets.length > 0)
}

export const history = async (ticker: string) => (await ask<{ points: [number, number][] }>('candles', { ticker })).points

export const openBets = async (alias: Address) => (await ask<{ positions: Bet[] }>('positions', { alias })).positions

export async function holdings(alias: Address): Promise<{ usdc: bigint; cash: bigint; isSetUp: boolean }> {
  const accounts = [await ata(alias, USDC_MINT), await ata(alias, CASH_MINT, TOKEN_2022_PROGRAM)]
  const { value } = await aliasRpc
    .getMultipleAccounts(accounts, { encoding: 'base64', commitment: 'confirmed' })
    .send()
  const [usdc, cash] = value.map((info) => info && bytes(info.data))
  return {
    usdc: usdc ? tokenAmount(usdc) : 0n,
    cash: cash ? tokenAmount(cash) : 0n,
    isSetUp: closesOnlyBy(usdc, accounts[0]!) && closesOnlyBy(cash, accounts[1]!),
  }
}

export async function setUpPredictions(alias: TransactionPartialSigner, sponsor: Address): Promise<void> {
  const { value: blockhash } = await aliasRpc.getLatestBlockhash({ commitment: 'confirmed' }).send()
  const message = poolTransaction(createNoopSigner(sponsor), blockhash, await predictionsSetup(alias, sponsor))
  await send('setup', getBase64EncodedWireTransaction(await partiallySignTransactionMessageWithSigners(message)), blockhash.lastValidBlockHeight)
}

const settingUp = new Map<Address, Promise<void>>()

export function ensureSetUp(alias: TransactionPartialSigner, sponsor: Address): Promise<void> {
  const running = settingUp.get(alias.address)
  if (running) return running
  const work = holdings(alias.address).then(({ isSetUp }) => (isSetUp ? undefined : setUpPredictions(alias, sponsor)))
  settingUp.set(alias.address, work)
  work.catch(() => settingUp.delete(alias.address))
  return work
}

const offer = (quote: Quoted, route: Offer['route'], fee: bigint): Offer => ({
  pays: BigInt(quote.inAmount),
  fee,
  gets: BigInt(quote.outAmount),
  atLeast: BigInt(quote.minOutAmount),
  route,
  transaction: quote.transaction,
  lastValidBlockHeight: BigInt(quote.lastValidBlockHeight),
})

export async function quoteTrade(alias: Address, sponsor: Address, inputMint: Address, outputMint: Address, amount: bigint): Promise<Offer> {
  const order = await ask<WorldOrder & Quoted>('order', { alias, inputMint, outputMint, amount: amount.toString() })
  const refusal = worldOrderRefusal(order, { alias, inputMint, outputMint, amount }, sponsor, (await sponsorFeeAccounts(sponsor)).cash)
  if (refusal) throw new Error(`refused World's order: ${refusal}`)
  return offer(order, 'trade', worldFee(order))
}

export async function quoteSwap(alias: Address, sponsor: Address, inputMint: Address, amount: bigint): Promise<Offer> {
  const quote = await ask<Quoted>('swap', { alias, inputMint, amount: amount.toString() })
  const refusal = await cashSwapRefusal(new Uint8Array(getBase64Encoder().encode(quote.transaction)), sponsor, { alias, inputMint, amount })
  if (refusal) throw new Error(`refused Jupiter's swap: ${refusal}`)
  return offer(quote, 'swap', SWAP_FEE)
}

export async function accept({ route, transaction, lastValidBlockHeight }: Offer, alias: TransactionPartialSigner): Promise<void> {
  const decoded = getTransactionDecoder().decode(getBase64Encoder().encode(transaction))
  const [signatures] = await alias.signTransactions([decoded as Parameters<typeof alias.signTransactions>[0][number]])
  const signed = { ...decoded, signatures: { ...decoded.signatures, ...signatures } }
  await send(route, getBase64EncodedWireTransaction(signed), lastValidBlockHeight)
}

async function cashOnceAbove(alias: Address, least: bigint): Promise<bigint> {
  for (let tries = 0; tries < BALANCE_TRIES; tries++) {
    const { cash } = await holdings(alias)
    if (cash >= least) return cash
    await new Promise((resolve) => setTimeout(resolve, BALANCE_RETRY_MS))
  }
  throw new Error('your USDC is now CASH, but its balance is slow to show. Nothing was bet: try again in a moment')
}

// World's fee is at most a tenth of price × (1 − price) a share, so a near-certain outcome needs a bigger bet to pay our cent
export function smallestBet(ask: string): bigint {
  const dollars = Math.ceil((0.11 / Math.max(1 - Number(ask), 0.001)) * 10) / 10
  return BigInt(Math.round(dollars * 1e6))
}

export const worseThan = (fresh: Offer, shown: Offer) => fresh.atLeast * shown.pays < shown.atLeast * fresh.pays

export function swapFor(missing: bigint): bigint {
  const wanted = missing + SWAP_FEE
  return wanted > SMALLEST_SWAP ? wanted : SMALLEST_SWAP
}

// World takes CASH: swap what is missing, then bet only if the price still holds
export async function placeBet(alias: TransactionPartialSigner, sponsor: Address, mint: Address, shown: Offer): Promise<Offer | undefined> {
  const { cash } = await holdings(alias.address)
  let bet = shown
  if (cash < shown.pays) {
    const swap = await quoteSwap(alias.address, sponsor, USDC_MINT, swapFor(shown.pays - cash))
    await accept(swap, alias)
    const now = await cashOnceAbove(alias.address, cash + swap.atLeast)
    bet = await quoteTrade(alias.address, sponsor, CASH_MINT, mint, now < shown.pays ? now : shown.pays)
    if (worseThan(bet, shown)) return bet
  }
  await accept(bet, alias)
  return undefined
}

export function cashSource(alias: TransactionPartialSigner, sponsor: Address, cash: bigint): Source {
  const spendFor = (amount: bigint) => ((amount + SWAP_FEE) * 100n) / 99n + 1n
  const free = (cash * 99n) / 100n - SWAP_FEE - 1n
  return {
    free: cash >= SMALLEST_SWAP && free > 0n ? free : 0n,
    busy: false,
    label: 'CASH to USDC',
    cost: () => SWAP_FEE,
    async takeOut(amount) {
      await ensureSetUp(alias, sponsor)
      const spend = spendFor(amount)
      const swap = await quoteSwap(alias.address, sponsor, CASH_MINT, spend > SMALLEST_SWAP ? spend : SMALLEST_SWAP)
      if (swap.atLeast < amount) throw new Error('CASH is trading too far below USDC right now. Try again later')
      await accept(swap, alias)
    },
  }
}
