import {
  ata,
  deposit,
  liquidationMark,
  margin,
  markOf,
  openUser,
  type PhoenixAccounts,
  placeMarketOrder,
  poolKeys,
  USDC_MINT,
  unrealizedPnl,
  withdraw,
} from '@nameless/sdk'
import type { Instruction, TransactionPartialSigner } from '@solana/kit'
import { useEffect, useMemo, useState } from 'react'
import { phoenixAccounts, sendSponsored, type Snapshot, snapshotReader, sponsorSigner } from './chain.ts'
import { SLIPPAGE_BPS } from './config.ts'
import { BASE_LOT_DECIMALS, parseAmount, price, size, usd } from './format.ts'

const POLL_MS = 3_000
const BPS = 10_000n

export function Trade({ alias }: { alias: TransactionPartialSigner }) {
  const [phoenix, setPhoenix] = useState<PhoenixAccounts>()
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [status, setStatus] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [amount, setAmount] = useState('')
  const [marketIndex, setMarketIndex] = useState(0)
  const [orderSize, setOrderSize] = useState('')

  useEffect(() => {
    phoenixAccounts().then(setPhoenix, (error: unknown) => setStatus(String(error)))
  }, [])

  const read = useMemo(() => (phoenix ? snapshotReader(alias.address, phoenix) : undefined), [alias, phoenix])
  useEffect(() => {
    if (!read) return
    let live = true
    const tick = () =>
      read().then(
        (next) => live && setSnapshot(next),
        (error: unknown) => live && setStatus(error instanceof Error ? error.message : String(error)),
      )
    tick()
    const timer = setInterval(tick, POLL_MS)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [read])

  if (!snapshot || !phoenix) return <section>{status ?? 'Loading the pool…'}</section>
  const { pool, user, markets, aliasUsdc } = snapshot
  const health = user ? margin(user, pool, markets) : undefined
  const market = pool.markets.find((candidate) => candidate.index === marketIndex)
  const marketData = markets.get(marketIndex)
  const symbol = market?.symbol ?? ''
  const decimals = BASE_LOT_DECIMALS[symbol] ?? 0
  const baseLots = parseAmount(orderSize, decimals)
  const notional = baseLots && marketData ? baseLots * markOf(marketData) : undefined

  async function act(label: string, build: () => Promise<Instruction[]>) {
    setBusy(true)
    setStatus(`${label}…`)
    try {
      const signature = await sendSponsored(await build())
      setStatus(`${label} done: ${signature.slice(0, 16)}…`)
      setSnapshot(await read!())
    } catch (error) {
      setStatus(`${label} failed: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setBusy(false)
    }
  }

  const usdcAmount = parseAmount(amount, 6)
  const keys = poolKeys()

  async function order(side: 'buy' | 'sell', lots: bigint, reduceOnly: boolean, index = marketIndex) {
    const target = pool.markets.find((candidate) => candidate.index === index)
    const data = markets.get(index)
    if (!target || !data) throw new Error('market not loaded')
    const band = (data.markTicks * SLIPPAGE_BPS) / BPS
    return placeMarketOrder(alias, await keys, phoenix!, {
      marketIndex: index,
      orderbook: target.phoenixMarket,
      side,
      baseLots: lots,
      limitPriceTicks: side === 'buy' ? data.markTicks + band : data.markTicks - band,
      reduceOnly,
    })
  }

  return (
    <>
      <section>
        <h2>Account</h2>
        <dl>
          <dt>In your private account</dt>
          <dd>{usd(aliasUsdc)} USDC</dd>
          <dt>Collateral in the pool</dt>
          <dd>{user ? usd(user.collateral) : 'no pool account yet'}</dd>
          {health && (
            <>
              <dt>Equity</dt>
              <dd>{usd(health.equity)}</dd>
              <dt>Withdrawable</dt>
              <dd>{usd(health.free)}</dd>
            </>
          )}
        </dl>
        <input placeholder="USDC amount" value={amount} onChange={(event) => setAmount(event.target.value)} />
        <button
          disabled={busy || !usdcAmount || usdcAmount > aliasUsdc}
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
          disabled={busy || !usdcAmount || !health || usdcAmount > health.free}
          onClick={() =>
            act('Withdraw', async () => [
              await withdraw(alias, await keys, phoenix, await ata(alias.address, USDC_MINT), usdcAmount!),
            ])
          }
        >
          Withdraw to private account
        </button>
        {pool.paused && <p className="warn">The pool is paused: new orders and deposits are off. Withdrawals still work.</p>}
      </section>

      <section>
        <h2>Trade</h2>
        <div className="row">
          {pool.markets
            .filter((candidate) => candidate.enabled)
            .map((candidate) => {
              const data = markets.get(candidate.index)
              return (
                <button
                  key={candidate.index}
                  className={candidate.index === marketIndex ? 'selected' : ''}
                  onClick={() => setMarketIndex(candidate.index)}
                >
                  {candidate.symbol} {data ? price(markOf(data), candidate.symbol) : '…'}
                </button>
              )
            })}
        </div>
        <input
          placeholder={`size in ${symbol}`}
          value={orderSize}
          onChange={(event) => setOrderSize(event.target.value)}
        />
        {notional !== undefined && market && (
          <p>
            Notional {usd(notional)} · margin needed {usd((notional * BigInt(market.imBps)) / BPS)} · fills within{' '}
            {Number(SLIPPAGE_BPS) / 100}% of the mark or not at all
          </p>
        )}
        <button disabled={busy || !baseLots || !user} onClick={() => act('Buy', async () => [await order('buy', baseLots!, false)])}>
          Long
        </button>
        <button disabled={busy || !baseLots || !user} onClick={() => act('Sell', async () => [await order('sell', baseLots!, false)])}>
          Short
        </button>
      </section>

      {user && user.positions.length > 0 && (
        <section>
          <h2>Positions</h2>
          <table>
            <thead>
              <tr>
                <th>Market</th>
                <th>Size</th>
                <th>Entry</th>
                <th>Mark</th>
                <th>PnL</th>
                <th>Liquidation</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {user.positions.map((position) => {
                const config = pool.markets.find((candidate) => candidate.index === position.marketIndex)
                const data = markets.get(position.marketIndex)
                if (!config || !data) return null
                const liquidation = liquidationMark(user, pool, markets, position.marketIndex)
                const close = position.baseLots > 0n ? 'sell' : 'buy'
                const lots = position.baseLots > 0n ? position.baseLots : -position.baseLots
                return (
                  <tr key={position.marketIndex}>
                    <td>{config.symbol}</td>
                    <td>{size(position.baseLots, config.symbol)}</td>
                    <td>{price(-position.virtualQuoteLots / position.baseLots, config.symbol)}</td>
                    <td>{price(markOf(data), config.symbol)}</td>
                    <td>{usd(unrealizedPnl(position, markOf(data)))}</td>
                    <td>{liquidation ? price(liquidation, config.symbol) : '—'}</td>
                    <td>
                      <button
                        disabled={busy}
                        onClick={() => act('Close', async () => [await order(close, lots, true, position.marketIndex)])}
                      >
                        Close
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </section>
      )}
      {status && <p className="status">{status}</p>}
    </>
  )
}
