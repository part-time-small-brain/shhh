import { address } from '@solana/kit'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('./config.ts', () => ({ ALIAS_RPC_URL: 'https://alias.example', SERVER_URL: 'https://server.example', SLIPPAGE_BPS: 100n }))
const { Trade } = await import('./Trade.tsx')

const waiting = (pollError: string, blocked: boolean, alias?: unknown) =>
  renderToStaticMarkup(<Trade pool={{ live: undefined, pollError, blocked } as never} alias={alias as never} onConnect={() => {}} onPortfolio={() => {}} />)

const ORDERBOOK = address('71Si24E4uc3oCaPbPZTozC1ptSNNqygjjebxSmErSsC2')
const market = (index: number, symbol: string, enabled: boolean) => ({ index, symbol, phoenixMarket: ORDERBOOK, imBps: 2000, mmBps: 1000, enabled })
const data = { orderbook: ORDERBOOK, markTicks: 5972n, markSlot: 100n, tickSize: 100n, baseLotDecimals: 2, cumulativeFunding: 0n }

function trading(user: unknown, markets = [market(0, 'SOL', true)]) {
  const pool = { paused: false, insurance: 0n, feeBps: 5, orderFee: 10_000n, depositFee: 10_000n, withdrawFee: 10_000n, userCap: 2n ** 64n - 1n, poolCap: 2n ** 64n - 1n, totalCollateral: 0n, markets }
  const live = { pool, user, markets: new Map(markets.map(({ index }) => [index, data])), aliasUsdc: 42_000_000n, slot: 100n, phoenix: {} }
  return renderToStaticMarkup(
    <Trade pool={{ live, health: undefined, waitsForMark: false, blocked: false, busy: false } as never} alias={{ address: ORDERBOOK } as never} onConnect={() => {}} onPortfolio={() => {}} />,
  )
}

describe('Trade before the pool loads', () => {
  it('says trading is not available in a geofenced region instead of promising to retry', () => {
    const html = waiting('Phoenix accounts unavailable: Error: not available in your region', true)
    expect(html).toContain('Trading isn&#x27;t available where you are.')
    expect(html).not.toContain('Connect')
    expect(html).not.toContain('Trying again')
  })

  it('says a connected account has no positions only when the pool does not exist yet, never while it is unreadable', () => {
    const alias = { address: 'alias' }
    expect(waiting('the pool is not initialized on this cluster', false, alias)).toContain('No open positions.')
    expect(waiting('upstream unavailable', false, alias)).not.toContain('No open positions.')
  })

  it('still says it retries when the market is only unreachable', () => {
    expect(waiting('Phoenix accounts unavailable: Error: upstream unavailable', false)).toContain('Trying again')
  })
})

describe('Trade with the pool loaded', () => {
  it('lists markets the admin adds later and hides disabled ones, from the pool alone', () => {
    const html = trading(null, [market(0, 'SOL', true), market(1, 'BTC', false), market(5, 'JUP', true)])
    expect(html).toContain('JUP<span class="quiet">-perp</span>')
    expect(html).not.toContain('BTC')
  })

  it('sends an alias without pool collateral to Portfolio instead of offering an order', () => {
    for (const user of [null, { collateral: 0n, positions: [] }]) {
      const html = trading(user)
      expect(html).toContain('>Deposit</button>')
      expect(html).toContain('Move $42.00 into the pool')
      expect(html).not.toContain('class="wide long"')
    }
  })
})
