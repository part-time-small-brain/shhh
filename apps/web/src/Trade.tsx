import {
  afterOrder,
  closeOrder,
  isStale,
  limitTicks,
  liquidationMark,
  type MarketData,
  markOf,
  orderFees,
  placeMarketOrder,
  poolKeys,
  reducesOnly,
  requirement,
  unrealizedPnl,
  usdPerUnit,
} from '@shhh/sdk'
import type { Address, TransactionPartialSigner } from '@solana/kit'
import { useEffect, useState } from 'react'
import { amountProblem, typedAmount } from './AmountInput.tsx'
import { type Candle, Chart, dollars, type PriceLine, useCandles } from './Chart.tsx'
import { phoenixTakerFeeMicro } from './chain.ts'
import { SLIPPAGE_BPS } from './config.ts'
import { attempt, parseAmount, price, size, usd, usdExact } from './format.ts'
import type { Pool } from './usePool.ts'
import './trade.css'

const keys = poolKeys()
const FALLBACK_SYMBOLS = ['SOL', 'BTC']
const PERCENTS = [25n, 50n, 75n, 100n]
const MICRO = 1_000_000n

type Side = 'buy' | 'sell'
type Props = { pool: Pool; alias: TransactionPartialSigner | undefined; onConnect: () => void; onPortfolio: () => void }

function day(candles: Candle[] | null | undefined, now: number | undefined) {
  const first = candles?.[0]
  if (!candles || !first) return undefined
  const change = (now ?? candles.at(-1)!.close) - first.open
  return {
    change,
    percent: (change / first.open) * 100,
    high: Math.max(...candles.map((candle) => candle.high)),
    low: Math.min(...candles.map((candle) => candle.low)),
  }
}

function Change({ stats }: { stats: ReturnType<typeof day> }) {
  if (!stats) return <span>–</span>
  const sign = stats.change >= 0 ? '+' : '-'
  return (
    <span className={stats.change >= 0 ? 'green' : 'red'}>
      {sign}
      {dollars(Math.abs(stats.change))} ({sign}
      {Math.abs(stats.percent).toFixed(2)}%)
    </span>
  )
}

const percentText = (micro: number) => `${(micro / 10_000).toLocaleString('en-US', { maximumFractionDigits: 4 })}%`
const dollarsText = (quoteLots: bigint) => (Number(quoteLots / 10_000n) / 100).toFixed(2)

export function Trade({ pool: { live, health, waitsForMark, pollError, blocked, status, busy, act }, alias, onConnect, onPortfolio }: Props) {
  const [picked, setPicked] = useState<string>()
  const [picking, setPicking] = useState(false)
  const [side, setSide] = useState<Side>('buy')
  const [spend, setSpend] = useState('')
  const [reduceOnly, setReduceOnly] = useState(false)
  const [tab, setTab] = useState<'positions' | 'balances'>('positions')
  const [takerFees, setTakerFees] = useState<Record<Address, number>>({})

  const listed = live ? live.pool.markets.filter((candidate) => candidate.enabled && live.markets.has(candidate.index)) : []
  const symbols = live ? listed.map((candidate) => candidate.symbol) : FALLBACK_SYMBOLS
  const candles = useCandles(symbols)
  const market = listed.find((candidate) => candidate.symbol === picked) ?? listed[0]
  const symbol = market?.symbol ?? picked ?? FALLBACK_SYMBOLS[0]!
  const orderbook = market?.phoenixMarket
  const taker: number | undefined = orderbook ? takerFees[orderbook] : undefined

  useEffect(() => {
    if (!orderbook || orderbook in takerFees) return
    phoenixTakerFeeMicro(orderbook).then(
      (micro) => setTakerFees((known) => ({ ...known, [orderbook]: micro })),
      () => undefined,
    )
  }, [orderbook])

  const markData = (index: number) => live?.markets.get(index)
  const markDollars = (data: MarketData | undefined) => (data && data.markTicks > 0n ? usdPerUnit(markOf(data), data.baseLotDecimals) : undefined)
  const data = market && markData(market.index)
  const stale = (target: MarketData | undefined) => !live || !target || isStale(target, live.slot)
  const today = day(candles[symbol], markDollars(data))
  const verb = side === 'buy' ? 'Long' : 'Short'

  function pick(next: string) {
    setPicked(next)
    setPicking(false)
  }

  const marketBar = (
    <div className="panel market-bar">
      <details className="picker" open={picking} onToggle={(event) => setPicking(event.currentTarget.open)}>
        <summary>
          <strong>{symbol}</strong>
          <span className="quiet">perp</span>
          {market && <span className="badge">{Math.floor(10_000 / market.imBps)}x</span>}
        </summary>
        <ul>
          {(live ? listed : FALLBACK_SYMBOLS.map((fallback) => ({ symbol: fallback, index: undefined }))).map((candidate) => {
            const candidateMark = candidate.index === undefined ? undefined : markDollars(markData(candidate.index))
            return (
              <li key={candidate.symbol}>
                <button aria-current={candidate.symbol === symbol || undefined} onClick={() => pick(candidate.symbol)}>
                  <strong>
                    {candidate.symbol}
                    <span className="quiet">-perp</span>
                  </strong>
                  <span>{candidateMark === undefined ? '–' : dollars(candidateMark)}</span>
                  <Change stats={day(candles[candidate.symbol], candidateMark)} />
                </button>
              </li>
            )
          })}
        </ul>
      </details>
      <dl className="market-stats">
        <div>
          <dt>Mark</dt>
          <dd>
            {data ? price(markOf(data), data.baseLotDecimals) : '–'}
            {data && stale(data) && <span className="badge yellow">stale</span>}
          </dd>
        </div>
        <div>
          <dt>24h change</dt>
          <dd>
            <Change stats={today} />
          </dd>
        </div>
        <div>
          <dt>24h high</dt>
          <dd>{today ? dollars(today.high) : '–'}</dd>
        </div>
        <div>
          <dt>24h low</dt>
          <dd>{today ? dollars(today.low) : '–'}</dd>
        </div>
        <div>
          <dt>Max leverage</dt>
          <dd>{market ? `${Math.floor(10_000 / market.imBps)}x` : '–'}</dd>
        </div>
      </dl>
      {live && pollError && (
        <span className="badge yellow" title={pollError}>
          not updating
        </span>
      )}
    </div>
  )

  const sideSwitch = (
    <div className="seg">
        <button className="long" aria-pressed={side === 'buy'} onClick={() => setSide('buy')}>
          Long
        </button>
        <button className="short" aria-pressed={side === 'sell'} onClick={() => setSide('sell')}>
          Short
        </button>
    </div>
  )
  const sizeBox = (
    <label className="box">
      <span>Order size, USD</span>
      <input inputMode="decimal" autoComplete="off" placeholder="0.00" value={spend} onChange={(event) => setSpend(typedAmount(event.target.value, spend))} />
    </label>
  )

  const connectLink = (what: string) => (
    <p className="hint empty">
      <button className="link" onClick={onConnect}>
        Connect a wallet
      </button>{' '}
      to see your {what}.
    </p>
  )

  if (!live) {
    return (
      <div className="trade-page">
        {marketBar}
        <section className="panel chart-panel">
          <Chart symbol={symbol} candles={candles[symbol]} lines={[]} />
        </section>
        <aside className="panel order-panel">
          <div className="tabs" role="tablist">
            <button role="tab" aria-selected="true">
              Market
            </button>
          </div>
          <div className="panel-body">
            {sideSwitch}
            {sizeBox}
            <p className="hint">
              {blocked
                ? "Trading isn't available where you are."
                : !pollError
                  ? 'Loading the pool…'
                  : pollError.includes('not initialized')
                    ? "Trading isn't open yet."
                    : "Can't reach the market. Trying again."}
            </p>
            {!alias && !blocked && (
              <button className="wide hot" onClick={onConnect}>
                Connect wallet
              </button>
            )}
          </div>
        </aside>
        <section className="panel account-panel">
          <div className="tabs" role="tablist">
            <button role="tab" aria-selected="true">
              Positions
            </button>
          </div>
          {!alias && !blocked && connectLink('positions')}
          {alias && pollError?.includes('not initialized') && <p className="hint empty">No open positions.</p>}
        </section>
      </div>
    )
  }

  const { pool, user, markets, aliasUsdc, phoenix } = live
  const positions = user?.positions ?? []
  const places = data?.baseLotDecimals ?? 0
  const mark = data ? markOf(data) : 0n
  const wanted = parseAmount(spend, 6)
  const baseLots = wanted && mark > 0n ? wanted / mark : 0n
  const notional = baseLots * mark
  const held = market && positions.find((position) => position.marketIndex === market.index)
  const heldLots = held?.baseLots ?? 0n
  const fees = orderFees(notional, pool, taker ?? 0)
  const liquidation = user && held && attempt(() => liquidationMark(user, pool, markets, held.marketIndex))
  const ordered =
    user && market && data && baseLots > 0n ? afterOrder(user, market.index, side === 'buy' ? baseLots : -baseLots, data, fees.total) : undefined
  const liquidatesAt = ordered && market ? attempt(() => liquidationMark(ordered, pool, markets, market.index)) : liquidation
  const noMoney = !user || (user.collateral <= 0n && user.positions.length === 0)
  const perDollarMicro = market ? BigInt((market.imBps + pool.feeBps) * 100 + (taker ?? 0)) + SLIPPAGE_BPS * 100n : 0n
  const maxNotional = market && health && health.free > pool.orderFee ? ((health.free - pool.orderFee) * MICRO) / perDollarMicro : 0n
  const reduceRefusal = !reduceOnly
    ? undefined
    : heldLots === 0n
      ? `Reduce only needs an open ${symbol} position.`
      : heldLots > 0n === (side === 'buy')
        ? `Reduce only: pick ${heldLots > 0n ? 'Short' : 'Long'} to shrink your ${heldLots > 0n ? 'long' : 'short'}.`
        : reducesOnly(heldLots, side, baseLots)
          ? undefined
          : `Reduce only: at most ${size(heldLots > 0n ? heldLots : -heldLots, places, symbol)}.`
  const sizeProblem = spend === '' ? undefined : (amountProblem(spend) ?? (baseLots === 0n && mark > 0n ? `The smallest ${symbol} order is ${usd(mark + 9_999n)}.` : undefined))

  async function order(index: number, orderSide: Side, lots: bigint, reduce: boolean) {
    if (!alias) throw new Error('connect a wallet first')
    const target = pool.markets.find((candidate) => candidate.index === index)
    const targetData = markets.get(index)
    if (!target || !targetData) throw new Error('market not loaded')
    return placeMarketOrder(alias, await keys, phoenix, {
      marketIndex: index,
      orderbook: target.phoenixMarket,
      side: orderSide,
      baseLots: lots,
      limitPriceTicks: limitTicks(targetData.markTicks, orderSide, SLIPPAGE_BPS),
      reduceOnly: reduce,
    })
  }

  function priceLines(): PriceLine[] {
    if (!data) return []
    const toDollars = (value: bigint) => usdPerUnit(value, places)
    return [
      ...(mark > 0n ? [{ label: 'Now', price: toDollars(mark), kind: 'mark' as const }] : []),
      ...(held ? [{ label: 'Your entry', price: toDollars(-held.virtualQuoteLots / held.baseLots), kind: 'entry' as const }] : []),
      ...(liquidation ? [{ label: 'Liquidation', price: toDollars(liquidation), kind: 'liquidation' as const }] : []),
    ]
  }

  return (
    <div className="trade-page">
      {marketBar}
      <section className="panel chart-panel">
        <Chart symbol={symbol} candles={candles[symbol]} lines={priceLines()} />
      </section>

      <aside className="panel order-panel">
        <div className="tabs" role="tablist">
          <button role="tab" aria-selected="true">
            Market
          </button>
        </div>
        <div className="panel-body">
          {sideSwitch}
          <dl className="kv">
            <div>
              <dt>Available to trade</dt>
              <dd>{!alias ? '–' : health ? usd(health.free) : '$0.00'}</dd>
            </div>
            <div>
              <dt>Position</dt>
              <dd className={heldLots === 0n ? '' : heldLots > 0n ? 'green' : 'red'}>{heldLots === 0n ? '–' : size(heldLots, places, symbol)}</dd>
            </div>
          </dl>
          {sizeBox}
          <p className="hint size-line">{baseLots > 0n ? `≈ ${size(baseLots, places, symbol)}` : (sizeProblem ?? `Size in ${symbol}, whole lots`)}</p>
          {maxNotional > 0n && (
            <div className="percents">
              {PERCENTS.map((percent) => (
                <button key={percent} className="secondary small" onClick={() => setSpend(dollarsText((maxNotional * percent) / 100n))}>
                  {percent.toString()}%
                </button>
              ))}
            </div>
          )}
          <label className="check">
            <input type="checkbox" checked={reduceOnly} onChange={(event) => setReduceOnly(event.target.checked)} />
            Reduce only
          </label>
          {pool.paused && !reduceOnly && <p className="warn">New orders and deposits are paused. Withdrawals still work.</p>}
          {!alias ? (
            <button className="wide hot" onClick={onConnect}>
              Connect wallet
            </button>
          ) : noMoney ? (
            <>
              <button className="wide hot" onClick={onPortfolio}>
                Deposit
              </button>
              <p className="hint">Add money in Portfolio first{aliasUsdc > 0n ? `: ${usd(aliasUsdc)} is waiting in your private account` : ''}.</p>
            </>
          ) : (
            <button
              className={`wide ${side === 'buy' ? 'long' : 'short'}`}
              disabled={busy || !market || stale(data) || baseLots === 0n || (reduceOnly ? reduceRefusal !== undefined : pool.paused)}
              onClick={() => act(verb, async () => [await order(market!.index, side, baseLots, reduceOnly)])}
            >
              {baseLots > 0n ? `${verb} ${size(baseLots, places, symbol)}` : verb}
            </button>
          )}
          {reduceRefusal && <p className="hint">{reduceRefusal}</p>}
          {data && stale(data) && <p className="hint">Phoenix's price is out of date: orders wait.</p>}
          {status && <p className="status">{status}</p>}
          <dl className="kv info">
            <div>
              <dt>Est. liquidation price</dt>
              <dd className="yellow">{liquidatesAt ? price(liquidatesAt, places) : '–'}</dd>
            </div>
            <div>
              <dt>Expected price</dt>
              <dd>{data ? price(mark, places) : '–'}</dd>
            </div>
            <div>
              <dt>Max slippage</dt>
              <dd>{Number(SLIPPAGE_BPS) / 100}%</dd>
            </div>
            <div>
              <dt>Order value, est.</dt>
              <dd>{usd(notional)}</dd>
            </div>
            <div>
              <dt>Margin required, est.</dt>
              <dd>{market ? usd(requirement(notional, market.imBps)) : '–'}</dd>
            </div>
            <div>
              <dt>Phoenix taker {taker === undefined ? '' : percentText(taker)}</dt>
              <dd>{taker === undefined ? '–' : usdExact(fees.taker)}</dd>
            </div>
            <div>
              <dt>Protocol {percentText(pool.feeBps * 100)}</dt>
              <dd>{usdExact(fees.protocol)}</dd>
            </div>
            <div>
              <dt>Order fee</dt>
              <dd>{usdExact(fees.flat)}</dd>
            </div>
            <div className="total">
              <dt>Fees, est.</dt>
              <dd>{taker === undefined ? '–' : usdExact(fees.total)}</dd>
            </div>
          </dl>
          <p className="hint">
            Estimates. Fills within {Number(SLIPPAGE_BPS) / 100}% of the mark, maybe partly.
          </p>
        </div>
      </aside>

      <section className="panel account-panel">
        <div className="tabs" role="tablist">
          <button role="tab" aria-selected={tab === 'positions'} onClick={() => setTab('positions')}>
            Positions ({positions.length})
          </button>
          <button role="tab" aria-selected={tab === 'balances'} onClick={() => setTab('balances')}>
            Balances
          </button>
        </div>
        {!alias && connectLink(tab)}
        {alias && tab === 'positions' && (
          <div className="account-body">
            {waitsForMark && <p className="warn">Phoenix's price is out of date: orders wait, and so do withdrawals while you have open positions.</p>}
            {positions.length === 0 && <p className="hint empty">Nothing open.</p>}
            {user && positions.length > 0 && (
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Market</th>
                      <th>Size</th>
                      <th>Entry</th>
                      <th>Mark</th>
                      <th>PnL, before funding</th>
                      <th>Liquidation</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {positions.map((position) => {
                      const target = markets.get(position.marketIndex)
                      const name = pool.markets.find((candidate) => candidate.index === position.marketIndex)?.symbol ?? `market ${position.marketIndex}`
                      const decimals = target?.baseLotDecimals ?? 0
                      const long = position.baseLots > 0n
                      const liquidates = attempt(() => liquidationMark(user, pool, markets, position.marketIndex))
                      const close = closeOrder(position)
                      const pnl = target && unrealizedPnl(position, markOf(target))
                      return (
                        <tr key={position.marketIndex}>
                          <td>
                            <strong>{name}</strong> <span className={long ? 'green' : 'red'}>{long ? 'long' : 'short'}</span>
                          </td>
                          <td>{size(long ? position.baseLots : -position.baseLots, decimals, name)}</td>
                          <td>{price(-position.virtualQuoteLots / position.baseLots, decimals)}</td>
                          <td>{target ? price(markOf(target), decimals) : 'unavailable'}</td>
                          <td className={pnl === undefined ? '' : pnl >= 0n ? 'green' : 'red'}>{pnl === undefined ? '–' : usd(pnl)}</td>
                          <td className="yellow">{liquidates ? price(liquidates, decimals) : '–'}</td>
                          <td className="end">
                            <button
                              className="secondary small"
                              disabled={busy || stale(target)}
                              onClick={() => act('Close', async () => [await order(position.marketIndex, close.side, close.baseLots, true)])}
                            >
                              Close
                            </button>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
        {alias && tab === 'balances' && (
          <div className="account-body">
            <dl className="stats">
              <div>
                <dt>Private account USDC</dt>
                <dd>{usd(aliasUsdc)}</dd>
              </div>
              <div>
                <dt>Collateral in the pool</dt>
                <dd>{user ? usd(user.collateral) : '$0.00'}</dd>
              </div>
              <div>
                <dt>Equity</dt>
                <dd>{health ? usd(health.equity) : '–'}</dd>
              </div>
              <div>
                <dt>Withdrawable</dt>
                <dd>{health ? usd(health.free) : '–'}</dd>
              </div>
            </dl>
            {pool.insurance < 0n && (
              <p className="warn">
                The pool is {usd(-pool.insurance)} short after a loss. Withdrawals and added margin pay a share of it, already counted in Withdrawable.
              </p>
            )}
            <button className="secondary" onClick={onPortfolio}>
              Deposit / withdraw in Portfolio
            </button>
          </div>
        )}
      </section>
    </div>
  )
}
