import {
  ata,
  closeOrder,
  deposit,
  depositCredit,
  isStale,
  limitTicks,
  liquidationMark,
  type MarketData,
  markOf,
  openUser,
  placeMarketOrder,
  poolKeys,
  requirement,
  setupFee,
  unrealizedPnl,
  USDC_MINT,
  usdPerUnit,
  withdraw,
} from '@shhh/sdk'
import type { TransactionPartialSigner } from '@solana/kit'
import { useState } from 'react'
import { AmountInput, amountProblem } from './AmountInput.tsx'
import { Chart, type PriceLine } from './Chart.tsx'
import { sponsorSigner } from './chain.ts'
import { SLIPPAGE_BPS } from './config.ts'
import { attempt, parseAmount, price, size, usd, usdExact } from './format.ts'
import type { Pool } from './usePool.ts'

const keys = poolKeys()

export function Trade({ pool: { live, health, waitsForMark, updatedAt, pollError, status, busy, act }, alias }: { pool: Pool; alias: TransactionPartialSigner }) {
  const [marketIndex, setMarketIndex] = useState<number>()
  const [side, setSide] = useState<'buy' | 'sell'>('buy')
  const [spend, setSpend] = useState('20')
  const [amount, setAmount] = useState('')

  if (!live) {
    return (
      <div className="trade">
        <main>
          <h1>Trade from the crowd.</h1>
          <p className="hint">{pollError ?? 'Loading the pool…'}</p>
        </main>
        <aside className="prices" />
      </div>
    )
  }
  const { pool, user, markets, aliasUsdc, slot, phoenix } = live
  const stale = (data: MarketData | undefined) => !data || isStale(data, slot)
  const tradable = pool.markets.filter((candidate) => candidate.enabled && markets.has(candidate.index))
  const market = tradable.find((candidate) => candidate.index === marketIndex) ?? tradable[0]
  const data = market && markets.get(market.index)
  const wanted = parseAmount(spend, 6)
  const baseLots = data && wanted ? wanted / markOf(data) : 0n
  const notional = data ? baseLots * markOf(data) : 0n
  const usdcAmount = parseAmount(amount, 6)
  const depositRoom = pool.userCap - (user && user.collateral > 0n ? user.collateral : 0n)
  const solIndex = pool.markets.find((candidate) => candidate.symbol === 'SOL')?.index
  const sol = solIndex === undefined ? undefined : markets.get(solIndex)
  const setup = sol ? setupFee(pool, user ?? null, sol, true) : 0n
  const credit = usdcAmount ? depositCredit(usdcAmount, pool, setup) : 0n
  const fees: [bigint, string][] = [
    [pool.depositFee, 'per deposit'],
    [setup, 'once on your first deposit'],
    [pool.withdrawFee, 'per withdrawal'],
    [pool.orderFee, 'per order'],
  ]
  const feeList = fees.filter(([fee]) => fee > 0n).map(([fee, what]) => `${usdExact(fee)} ${what}`)
  const positions = user?.positions ?? []
  const verb = side === 'buy' ? 'Long' : 'Short'

  async function order(index: number, orderSide: 'buy' | 'sell', lots: bigint, reduceOnly: boolean) {
    const target = pool.markets.find((candidate) => candidate.index === index)
    const targetData = markets.get(index)
    if (!target || !targetData) throw new Error('market not loaded')
    return placeMarketOrder(alias, await keys, phoenix, {
      marketIndex: index,
      orderbook: target.phoenixMarket,
      side: orderSide,
      baseLots: lots,
      limitPriceTicks: limitTicks(targetData.markTicks, orderSide, SLIPPAGE_BPS),
      reduceOnly,
    })
  }

  function priceLines(): PriceLine[] {
    if (!market || !data) return []
    const dollars = (value: bigint) => usdPerUnit(value, data.baseLotDecimals)
    const held = positions.find((position) => position.marketIndex === market.index)
    const liquidation = user && held && attempt(() => liquidationMark(user, pool, markets, market.index))
    return [
      { label: 'Now', price: dollars(markOf(data)), kind: 'mark' },
      ...(held ? [{ label: 'Your entry', price: dollars(-held.virtualQuoteLots / held.baseLots), kind: 'entry' as const }] : []),
      ...(liquidation ? [{ label: 'Liquidation', price: dollars(liquidation), kind: 'liquidation' as const }] : []),
    ]
  }

  return (
    <>
      <div className="trade">
        <main>
          <fieldset className="markets">
            <legend>Market</legend>
            {tradable.map((candidate) => {
              const candidateData = markets.get(candidate.index)
              return (
                <label key={candidate.index}>
                  <input type="radio" name="market" checked={candidate.index === market?.index} onChange={() => setMarketIndex(candidate.index)} />
                  <strong>{candidate.symbol}</strong> {candidateData && price(markOf(candidateData), candidateData.baseLotDecimals)}
                  {stale(candidateData) && ' (stale)'}
                </label>
              )
            })}
          </fieldset>
          <h1>
            Go{' '}
            <select aria-label="Direction" value={side} onChange={(event) => setSide(event.target.value as typeof side)}>
              <option value="buy">long</option>
              <option value="sell">short</option>
            </select>{' '}
            <label htmlFor="spend">with</label> <AmountInput id="spend" value={spend} onChange={setSpend} /> of {market?.symbol}.
          </h1>
          <div className="foot">
            {data && market && (
              <p>
                {amountProblem(spend) ??
                  (baseLots > 0n
                    ? `${usd(notional)} in whole lots. Opening it holds ${usd(requirement(notional, market.imBps))} of your collateral as margin, plus fees. Fills at most ${Number(SLIPPAGE_BPS) / 100}% from the price shown, possibly partly.`
                    : `The smallest ${market.symbol} order is ${usd(markOf(data) + 9_999n)}.`)}
              </p>
            )}
            {!user && <p>Move USDC into the pool below first.</p>}
            <button
              className={`wide ${side === 'buy' ? 'long' : 'short'}`}
              disabled={busy || !user || pool.paused || !market || stale(data) || baseLots === 0n}
              onClick={() => act(verb, async () => [await order(market!.index, side, baseLots, false)])}
            >
              {data && market && baseLots > 0n ? `${verb} ${size(baseLots, data.baseLotDecimals, market.symbol)}` : verb}
            </button>
            {status && <p className="status">{status}</p>}
          </div>
        </main>
        <aside className="prices">{market && <Chart symbol={market.symbol} lines={priceLines()} />}</aside>
      </div>

      <div className="page">
        {pool.paused && <p className="warn">The pool is paused: new orders and deposits are off. Withdrawals still work.</p>}
        {waitsForMark && <p className="warn">Phoenix's mark is stale: orders and withdrawals with open positions wait until it updates.</p>}
        <section>
          <h2>Your positions.</h2>
          {positions.length === 0 && <p className="hint">Nothing open.</p>}
          {user && positions.length > 0 && (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Market</th>
                    <th>Size</th>
                    <th>Entry</th>
                    <th>Now</th>
                    <th>Profit, before funding</th>
                    <th>Liquidation</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {positions.map((position) => {
                    const held = markets.get(position.marketIndex)
                    const symbol = pool.markets.find((candidate) => candidate.index === position.marketIndex)?.symbol ?? `market ${position.marketIndex}`
                    const places = held?.baseLotDecimals ?? 0
                    const long = position.baseLots > 0n
                    const liquidation = attempt(() => liquidationMark(user, pool, markets, position.marketIndex))
                    const close = closeOrder(position)
                    const pnl = held && unrealizedPnl(position, markOf(held))
                    return (
                      <tr key={position.marketIndex}>
                        <td>
                          <strong>{symbol}</strong> <span className={long ? 'green' : 'red'}>{long ? 'long' : 'short'}</span>
                        </td>
                        <td>{size(long ? position.baseLots : -position.baseLots, places, symbol)}</td>
                        <td>{price(-position.virtualQuoteLots / position.baseLots, places)}</td>
                        <td>{held ? price(markOf(held), places) : 'unavailable'}</td>
                        <td className={pnl === undefined ? '' : pnl >= 0n ? 'green' : 'red'}>{pnl === undefined ? '–' : usd(pnl)}</td>
                        <td className="yellow">{liquidation ? price(liquidation, places) : '–'}</td>
                        <td className="end">
                          <button
                            className="secondary small"
                            disabled={busy || stale(held)}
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
        </section>
      </div>
      <div className="night">
        <section className="page split">
          <h2>Your money.</h2>
          <div>
            <dl className="stats">
              <div>
                <dt>In your private account</dt>
                <dd>{usd(aliasUsdc)}</dd>
              </div>
              <div>
                <dt>Collateral in the pool</dt>
                <dd>{user ? usd(user.collateral) : '$0.00'}</dd>
              </div>
              {user && (
                <>
                  <div>
                    <dt>Equity</dt>
                    <dd>{health ? usd(health.equity) : '–'}</dd>
                  </div>
                  <div>
                    <dt>Withdrawable</dt>
                    <dd>{health ? usd(health.free) : '–'}</dd>
                  </div>
                </>
              )}
            </dl>
            <div className="field">
              <input aria-label="USDC to move" inputMode="decimal" placeholder="USDC to move" value={amount} onChange={(event) => setAmount(event.target.value)} />
              <button
                disabled={busy || pool.paused || !usdcAmount || usdcAmount > aliasUsdc || credit === 0n || credit > depositRoom}
                onClick={() =>
                  act('Deposit', async () => [...(user ? [] : [await openUser(alias, await sponsorSigner())]), await deposit(alias, await keys, phoenix, usdcAmount!)])
                }
              >
                Into the pool
              </button>
              <button
                className="secondary"
                disabled={busy || !usdcAmount || !health || usdcAmount > health.free || waitsForMark}
                onClick={() => act('Withdraw', async () => [await withdraw(alias, await keys, phoenix, await ata(alias.address, USDC_MINT), usdcAmount!)])}
              >
                Back to your private account
              </button>
            </div>
            <p className="status">
              At most {usd(pool.userCap)} in the pool per account.
              {feeList.length > 0 && ` Fees for the network costs we pay for you: ${feeList.join(', ')}.`}
              {usdcAmount && credit > 0n ? ` Moving ${usd(usdcAmount)} in credits ${usd(credit)}.` : ''}
              {usdcAmount && credit === 0n ? ' A deposit has to be more than its fees.' : ''}
            </p>
            {pool.insurance < 0n && (
              <p className="warn">
                The pool is {usd(-pool.insurance)} short after a loss its insurance couldn't cover. Each withdrawal pays what you ask for and takes a share of the shortfall in
                proportion to your collateral, and so does any margin you add now. Withdrawable above already counts it.
              </p>
            )}
            {status && <p role="status">{status}</p>}
            <p className="status">{pollError ? `Not updating: ${pollError}` : `Updated ${new Date(updatedAt).toLocaleTimeString()}`}</p>
          </div>
        </section>
      </div>
    </>
  )
}
