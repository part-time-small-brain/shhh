import {
  ata,
  closeOrder,
  deposit,
  isStale,
  limitTicks,
  liquidationMark,
  type MarketData,
  margin,
  markOf,
  openUser,
  type PhoenixAccounts,
  placeMarketOrder,
  poolKeys,
  requirement,
  USDC_MINT,
  unrealizedPnl,
  withdraw,
} from '@nameless/sdk'
import { address, type Instruction, isAddress, type TransactionPartialSigner } from '@solana/kit'
import { useEffect, useMemo, useRef, useState } from 'react'
import { assertFreshExit, exitUsdcAccount, phoenixAccounts, sendSponsored, type Snapshot, snapshotReader, sponsorSigner } from './chain.ts'
import type { Funder } from './owner.ts'
import { SLIPPAGE_BPS } from './config.ts'
import { parseAmount, price, size, usd } from './format.ts'
import type { MainWallet } from './wallet.ts'

const POLL_MS = 3_000
const RETRY_MS = 5_000
const keys = poolKeys()

function attempt<T>(compute: () => T): T | undefined {
  try {
    return compute()
  } catch {
    return undefined
  }
}

export function Trade({ main, funder, alias }: { main: MainWallet; funder: Funder; alias: TransactionPartialSigner }) {
  const [phoenix, setPhoenix] = useState<PhoenixAccounts>()
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [updatedAt, setUpdatedAt] = useState(0)
  const [pollError, setPollError] = useState<string>()
  const [status, setStatus] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [amount, setAmount] = useState('')
  const [marketIndex, setMarketIndex] = useState<number>()
  const [orderSize, setOrderSize] = useState('')
  const [destination, setDestination] = useState('')
  const [exitAmount, setExitAmount] = useState('')
  const latest = useRef(0)

  useEffect(() => {
    let live = true
    let timer: ReturnType<typeof setTimeout>
    const load = () =>
      phoenixAccounts().then(
        (accounts) => live && setPhoenix(accounts),
        (error: unknown) => {
          if (!live) return
          setPollError(`Phoenix accounts unavailable: ${String(error)}`)
          timer = setTimeout(load, RETRY_MS)
        },
      )
    load()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [])

  const read = useMemo(() => (phoenix ? snapshotReader(alias.address, phoenix) : undefined), [alias, phoenix])

  async function refresh() {
    if (!read) return
    const ticket = ++latest.current
    try {
      const next = await read()
      if (ticket !== latest.current) return
      setSnapshot(next)
      setUpdatedAt(Date.now())
      setPollError(undefined)
    } catch (error) {
      if (ticket === latest.current) setPollError(error instanceof Error ? error.message : String(error))
    }
  }

  useEffect(() => {
    if (!read) return
    let live = true
    let timer: ReturnType<typeof setTimeout>
    const loop = async () => {
      if (!document.hidden) await refresh()
      if (live) timer = setTimeout(loop, POLL_MS)
    }
    void loop()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [read])

  if (!snapshot || !phoenix) return <section className="hint">{pollError ?? 'Loading the pool…'}</section>
  const { pool, user, markets, aliasUsdc, slot } = snapshot
  const tradable = pool.markets.filter((candidate) => candidate.enabled && markets.has(candidate.index))
  const market = tradable.find((candidate) => candidate.index === marketIndex) ?? tradable[0]
  const marketData = market ? markets.get(market.index) : undefined
  const stale = (data: MarketData | undefined) => !data || isStale(data, slot)
  const health = user ? attempt(() => margin(user, pool, markets)) : undefined
  const hasPositions = (user?.positions.length ?? 0) > 0
  const anyStale = user?.positions.some((position) => stale(markets.get(position.marketIndex))) ?? false
  const baseLots = marketData ? parseAmount(orderSize, marketData.baseLotDecimals) : undefined
  const notional = baseLots && marketData ? baseLots * markOf(marketData) : undefined
  const usdcAmount = parseAmount(amount, 6)
  const depositRoom = pool.userCap - (user && user.collateral > 0n ? user.collateral : 0n)

  async function act(label: string, build: () => Promise<Instruction[]>) {
    setBusy(true)
    setStatus(`${label}…`)
    try {
      const signature = await sendSponsored(await build())
      setStatus(`${label} confirmed: ${signature.slice(0, 16)}…`)
    } catch (error) {
      setStatus(`${label} failed: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      await refresh()
      setBusy(false)
    }
  }

  async function order(index: number, side: 'buy' | 'sell', lots: bigint, reduceOnly: boolean) {
    const target = pool.markets.find((candidate) => candidate.index === index)
    const data = markets.get(index)
    if (!target || !data) throw new Error('market not loaded')
    return placeMarketOrder(alias, await keys, phoenix!, {
      marketIndex: index,
      orderbook: target.phoenixMarket,
      side,
      baseLots: lots,
      limitPriceTicks: limitTicks(data.markTicks, side, SLIPPAGE_BPS),
      reduceOnly,
    })
  }

  async function exit(): Promise<Instruction[]> {
    const wallet = address(destination.trim())
    await assertFreshExit(wallet, main, funder, alias.address)
    return [await withdraw(alias, await keys, phoenix!, await exitUsdcAccount(wallet), parseAmount(exitAmount, 6)!)]
  }

  const exitUsdc = parseAmount(exitAmount, 6)
  const decimals = (index: number) => markets.get(index)?.baseLotDecimals ?? 0
  const blockedOrder = busy || !user || pool.paused || !market || stale(marketData) || !baseLots

  return (
    <>
      <section id="trade">
        <h2>
          <span className="step">3</span>Account
        </h2>
        <dl className="stats">
          <div>
            <dt>In your private account</dt>
            <dd>{usd(aliasUsdc)} USDC</dd>
          </div>
          <div>
            <dt>Collateral in the pool</dt>
            <dd>{user ? usd(user.collateral) : 'no pool account yet'}</dd>
          </div>
          {user && (
            <>
              <div>
                <dt>Equity</dt>
                <dd>{health ? usd(health.equity) : 'mark unavailable'}</dd>
              </div>
              <div>
                <dt>Withdrawable</dt>
                <dd>{health ? usd(health.free) : 'mark unavailable'}</dd>
              </div>
            </>
          )}
        </dl>
        <div className="field">
          <input placeholder="USDC amount" value={amount} onChange={(event) => setAmount(event.target.value)} />
          <button
            disabled={busy || pool.paused || !usdcAmount || usdcAmount > aliasUsdc || usdcAmount > depositRoom}
            onClick={() =>
              act('Deposit', async () => [
                ...(user ? [] : [await openUser(alias, await sponsorSigner())]),
                await deposit(alias, await keys, phoenix, usdcAmount!),
              ])
            }
          >
            Deposit to pool
          </button>
          <button
            className="secondary"
            disabled={busy || !usdcAmount || !health || usdcAmount > health.free || (hasPositions && anyStale)}
            onClick={() =>
              act('Withdraw', async () => [
                await withdraw(alias, await keys, phoenix, await ata(alias.address, USDC_MINT), usdcAmount!),
              ])
            }
          >
            Withdraw to private account
          </button>
        </div>
        <p className="status">Deposit limit per account: {usd(pool.userCap)}.</p>
        {pool.paused && <p className="warn">The pool is paused: new orders and deposits are off. Withdrawals still work.</p>}
        {hasPositions && anyStale && (
          <p className="warn">Phoenix's mark is stale: orders and withdrawals with open positions wait until it updates.</p>
        )}
      </section>

      <section>
        <h2>
          <span className="step">3</span>Trade
        </h2>
        <div className="row">
          {tradable.map((candidate) => {
            const data = markets.get(candidate.index)
            return (
              <button
                key={candidate.index}
                className={candidate.index === market?.index ? 'selected' : ''}
                onClick={() => setMarketIndex(candidate.index)}
              >
                {candidate.symbol} {data ? price(markOf(data), data.baseLotDecimals) : '…'}
                {stale(data) ? ' (stale)' : ''}
              </button>
            )
          })}
        </div>
        <div className="field">
          <input
            placeholder={`size in ${market?.symbol ?? ''}`}
            value={orderSize}
            onChange={(event) => setOrderSize(event.target.value)}
          />
          <button className="long" disabled={blockedOrder} onClick={() => act('Buy', async () => [await order(market!.index, 'buy', baseLots!, false)])}>
            Long
          </button>
          <button className="short" disabled={blockedOrder} onClick={() => act('Sell', async () => [await order(market!.index, 'sell', baseLots!, false)])}>
            Short
          </button>
        </div>
        {notional !== undefined && market && (
          <p className="hint">
            Notional {usd(notional)} · initial margin {usd(requirement(notional, market.imBps))} plus fees · fills at most{' '}
            {Number(SLIPPAGE_BPS) / 100}% from the mark shown, possibly partly
          </p>
        )}
      </section>

      {user && hasPositions && (
        <section>
          <h2>
            <span className="step">3</span>Positions
          </h2>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Market</th>
                  <th>Side</th>
                  <th>Size</th>
                  <th>Entry</th>
                  <th>Mark</th>
                  <th>PnL (excl. funding)</th>
                  <th>Liquidation</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {user.positions.map((position) => {
                  const config = pool.markets.find((candidate) => candidate.index === position.marketIndex)
                  const data = markets.get(position.marketIndex)
                  const symbol = config?.symbol ?? `market ${position.marketIndex}`
                  const places = decimals(position.marketIndex)
                  const liquidation = attempt(() => liquidationMark(user, pool, markets, position.marketIndex))
                  const close = closeOrder(position)
                  const pnl = data ? unrealizedPnl(position, markOf(data)) : undefined
                  return (
                    <tr key={position.marketIndex}>
                      <td>
                        <strong>{symbol}</strong>
                      </td>
                      <td className={position.baseLots > 0n ? 'green' : 'red'}>{position.baseLots > 0n ? 'Long' : 'Short'}</td>
                      <td>{size(position.baseLots > 0n ? position.baseLots : -position.baseLots, places, symbol)}</td>
                      <td>{price(-position.virtualQuoteLots / position.baseLots, places)}</td>
                      <td>{data ? price(markOf(data), places) : 'unavailable'}</td>
                      <td className={pnl === undefined ? '' : pnl >= 0n ? 'green' : 'red'}>{pnl === undefined ? '—' : usd(pnl)}</td>
                      <td className="warn">{liquidation ? price(liquidation, places) : '—'}</td>
                      <td className="end">
                        <button
                          className="secondary small"
                          disabled={busy || stale(data)}
                          onClick={() =>
                            act('Close', async () => [await order(position.marketIndex, close.side, close.baseLots, true)])
                          }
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
        </section>
      )}
      <section id="exit">
        <h2>
          <span className="step">4</span>Exit to a fresh wallet
        </h2>
        <p>Sends USDC from the pool straight to a wallet you name.</p>
        <p className="warn">
          On-chain this links your private account to that wallet. Your main wallet has no direct on-chain link to it;
          amounts and timing can still narrow it, especially with Fast. Use a wallet that never touched your main wallet, let
          funds rest first, and don't exit exactly what you deposited.
        </p>
        {'error' in funder && (
          <p className="warn">
            Exit is off: we couldn't look up who funded your main wallet ({funder.error}). Reload and reconnect to retry.
          </p>
        )}
        <div className="field">
          <input className="wide" placeholder="fresh wallet address" value={destination} onChange={(event) => setDestination(event.target.value)} />
          <input placeholder="USDC amount" value={exitAmount} onChange={(event) => setExitAmount(event.target.value)} />
          <button
            disabled={
              busy ||
              'error' in funder ||
              !isAddress(destination.trim()) ||
              !exitUsdc ||
              !health ||
              exitUsdc > health.free ||
              (hasPositions && anyStale)
            }
            onClick={() => act('Exit', exit)}
          >
            Exit
          </button>
        </div>
      </section>
      <div className="trade-status">
        {status && <p className="status">{status}</p>}
        <p className="status">
          {pollError ? `Not updating: ${pollError}` : `Updated ${new Date(updatedAt).toLocaleTimeString()}`}
        </p>
      </div>
    </>
  )
}
