import { CASH_MINT, USDC_MINT } from '@shhh/sdk'
import { address } from '@solana/kit'
import { afterEach, describe, expect, it, vi } from 'vitest'
import build from '../../../testdata/jupiter-build.json' with { type: 'json' }

vi.mock('./config.ts', () => ({ ALIAS_RPC_URL: 'https://alias.example', SERVER_URL: 'https://server.example' }))
const { accept, cashSource, cents, chance, history, openEvents, quoteSwap, quoteTrade, rulesText, smallestBet, swapFor, worseThan } = await import('./world.ts')

const ALIAS = address('9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM')
const SPONSOR = address('CP3AjcHe7GKcnz3sfepqFDWByUiN8rWN6TC6GvUNT9Gp')
const YES = address('EXntTHNmsPq6PU24cMxgo4CzcAwxWA9VP4gpdpKbUDVk')
const EMPTY_TRANSACTION = `AQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`
const server = (body: unknown, status = 200) => vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }))

describe('cashSource', () => {
  it('only offers USDC a swap of the CASH held is sure to return after its fee and slippage', async () => {
    const at = (cash: bigint) => cashSource({ address: ALIAS } as never, SPONSOR, cash).free
    expect(at(0n)).toBe(0n)
    expect(at(20_000n)).toBe(0n)
    for (const cash of [30_000n, 1_000_000n, 50_000_000n]) {
      const spent = ((at(cash) + 10_000n) * 100n) / 99n + 1n
      expect(spent).toBeLessThanOrEqual(cash)
      expect((spent * 994n) / 1_000n - 10_000n).toBeGreaterThanOrEqual(at(cash))
    }
  })
})

describe('smallestBet', () => {
  it('always pays the $0.01 fee at the highest rate World takes, however likely the outcome', () => {
    for (const ask of [0.02, 0.4, 0.76, 0.9, 0.95, 0.985, 0.99]) {
      const dollars = Number(smallestBet(String(ask))) / 1e6
      expect(0.1 * dollars * (1 - ask), String(ask)).toBeGreaterThan(0.01)
    }
    expect(smallestBet('0.5')).toBeLessThan(1_000_000n)
    expect(smallestBet('0.99')).toBe(11_000_000n)
  })
})

const market = (changes = {}) => ({
  ticker: 'm',
  status: 'active',
  yesBid: '0.40',
  yesAsk: '0.44',
  accounts: { [CASH_MINT]: { yesMint: YES, noMint: YES, isInitialized: true } },
  ...changes,
})

afterEach(() => vi.restoreAllMocks())

describe('what the server sends', () => {
  it('never becomes an offer when the order spends another amount or is not a World transaction', async () => {
    const order = { inputMint: CASH_MINT, outputMint: YES, inAmount: '9000000', outAmount: '2', minOutAmount: '2', executionMode: 'sync', transactionVersion: 'v1', transaction: EMPTY_TRANSACTION }
    server(order)
    await expect(quoteTrade(ALIAS, SPONSOR, CASH_MINT, YES, 1_000_000n)).rejects.toThrow('another amount')
    server({ ...order, inAmount: '1000000' })
    await expect(quoteTrade(ALIAS, SPONSOR, CASH_MINT, YES, 1_000_000n)).rejects.toThrow('not a v1 transaction')
    server({ inAmount: build.inAmount, outAmount: build.outAmount, minOutAmount: '1', transaction: EMPTY_TRANSACTION })
    await expect(quoteSwap(ALIAS, SPONSOR, USDC_MINT, 1_000_000n)).rejects.toThrow('not a v1 transaction')
  })

  it('lists only questions that can be bet on now', async () => {
    const closed = [market({ status: 'determined' }), market({ accounts: {} }), market({ yesBid: null, yesAsk: null })]
    server({ events: [{ ticker: 'a', markets: closed }, { ticker: 'b', markets: [...closed, market()] }, { ticker: 'c', markets: null }] })
    const events = await openEvents('crypto')
    expect(events.map(({ event, markets }) => [event.ticker, markets.length])).toEqual([['b', 1]])
    expect(chance(events[0]!.markets[0]!)).toBeCloseTo(0.42)
  })

  it('puts the likeliest outcome first', async () => {
    server({ events: [{ ticker: 'a', markets: [market({ ticker: 'draw', yesAsk: '0.2' }), market({ ticker: 'home', yesBid: '0.7', yesAsk: '0.72' }), market({ ticker: 'away' })] }] })
    expect((await openEvents('sports'))[0]!.markets.map(({ ticker }) => ticker)).toEqual(['home', 'away', 'draw'])
  })
})

describe('prices', () => {
  it('never shows a price World is not offering as a cent, nor rounds a near-certain one to a free or a $1 share', () => {
    expect([null, undefined, '', '0', '1', '1.2', 'abc', '-0.1'].map(cents)).toEqual(Array(8).fill(undefined))
    expect(['0.004', '0.015', '0.62', '0.994', '0.999369'].map(cents)).toEqual(['<1¢', '2¢', '62¢', '>99¢', '>99¢'])
  })

  it("asks only our server for a market's history, with the ticker escaped", async () => {
    const fetched = server({ points: [[1, 0.5]] })
    expect(await history('KX&alias=1')).toEqual([[1, 0.5]])
    expect(String(fetched.mock.calls[0]![0])).toBe('https://server.example/predictions/candles?ticker=KX%26alias%3D1')
  })
})

describe('rulesText', () => {
  it("fills World's rules template and leaves out rules it did not send", () => {
    const rulesPrimary = { template: 'If {team} wins by {deadline}, Yes. {unknown}', tokens: { team: { type: 'string', value: 'Spain' }, deadline: { type: 'timestamp', value: 1_748_419_500 } } }
    expect(rulesText(market({ rulesPrimary }) as never)).toMatch(/^If Spain wins by .*2025.*, Yes\. \{unknown\}$/)
    expect(rulesText(market() as never)).toBe('')
  })
})

describe('worseThan', () => {
  const at = (pays: bigint, atLeast: bigint) => ({ pays, gets: atLeast, atLeast, fee: 0n, route: 'trade' as const, transaction: '', lastValidBlockHeight: 1n })

  it('compares the price, not the size, since a swap can return a little less to bet with', () => {
    expect(worseThan(at(9_990_000n, 19_980_000n), at(10_000_000n, 20_000_000n))).toBe(false)
    expect(worseThan(at(10_000_000n, 19_999_999n), at(10_000_000n, 20_000_000n))).toBe(true)
  })
})

describe('swapFor', () => {
  it('swaps the missing CASH plus the $0.01 swap fee, never less than the server sponsors', () => {
    expect(swapFor(5_000_000n)).toBe(5_010_000n)
    expect(swapFor(1n)).toBe(20_001n)
  })
})

describe('sending', () => {
  const alias = { address: ALIAS, signTransactions: async () => [{}] } as never
  const offer = { pays: 1n, gets: 1n, atLeast: 1n, fee: 0n, route: 'trade' as const, transaction: '', lastValidBlockHeight: 1n }

  it('warns against betting twice only when the trade may have landed', async () => {
    const kit = await import('@solana/kit')
    const message = kit.pipe(
      kit.createTransactionMessage({ version: 0 }),
      (m) => kit.setTransactionMessageFeePayer(ALIAS, m),
      (m) => kit.setTransactionMessageLifetimeUsingBlockhash({ blockhash: '11111111111111111111111111111111' as never, lastValidBlockHeight: 1n }, m),
    )
    const transaction = kit.getBase64EncodedWireTransaction(kit.compileTransaction(message))
    server({ error: 'sponsor unavailable' }, 502)
    await expect(accept({ ...offer, transaction }, alias)).rejects.toThrow('may still have gone through')
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('connection lost'))
    await expect(accept({ ...offer, transaction }, alias)).rejects.toThrow('connection lost. It may still have gone through')
    server({ error: 'too many buys right now' }, 503)
    await expect(accept({ ...offer, transaction }, alias)).rejects.toThrow(/^too many buys right now$/)
    server({ error: 'this quote expired' }, 400)
    await expect(accept({ ...offer, transaction }, alias)).rejects.toThrow(/^this quote expired$/)
    server({ error: 'kora refused: Invalid transaction: Transaction simulation failed: Error processing Instruction 0: custom program error: 0x3a99' }, 400)
    await expect(accept({ ...offer, transaction }, alias)).rejects.toThrow(/^The price moved too fast, so nothing was traded$/)
    const answers: Record<string, unknown> = { getBlockHeight: 1, getSignatureStatuses: { context: { slot: 1 }, value: [{ err: { InstructionError: [0, { Custom: 15001 }] }, confirmationStatus: 'confirmed' }] } }
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_, init) => {
      const { method, id } = JSON.parse(String(init?.body)) as { method?: string; id?: string }
      return Response.json(method ? { jsonrpc: '2.0', id, result: answers[method] } : { signature: '5'.repeat(88) })
    })
    await expect(accept({ ...offer, transaction }, alias)).rejects.toThrow(/^The price moved too fast, so nothing was traded$/)
  })
})
