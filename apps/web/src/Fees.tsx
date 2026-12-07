import { grossFor, type RailTerms } from '@shhh/core'
import type { RailId } from '@shhh/rails'
import { MAX_TRADE_SLIPPAGE_BPS, setupFee } from '@shhh/sdk'
import { Connection } from '@solana/web3.js'
import { useEffect, useState } from 'react'
import type { AccountName } from './accounts.ts'
import { phoenixTakerFeeMicro } from './chain.ts'
import { ALIAS_RPC_URL, NIMBUS_GATEWAY_TOKEN } from './config.ts'
import { sol, usd, usdExact } from './format.ts'
import { GAS } from './gas.ts'
import { offeredRails } from './plans.ts'
import { RAILS } from './rails.ts'
import type { Pool } from './usePool.ts'

const recipient = new Connection(ALIAS_RPC_URL, 'confirmed')
export const RAIL_SOL: Record<RailId, string> = {
  'privacy-cash': 'network fee only',
  cloak: 'about 0.004 SOL rent for its note accounts',
  nimbus: 'about 0.003 SOL the first time, for its registration',
  magicblock: '0.00453928 SOL per transfer',
}
const SAMPLE = 100_000_000n

type Row = [step: string, who: string, fee: string]
type Terms = Partial<Record<RailId | 'gas', RailTerms>>

export const bps = (value: number | bigint) => `${(Number(value) / 100).toLocaleString('en-US', { maximumFractionDigits: 3 })}%`

export function railFee({ fee }: RailTerms): string {
  const fixed = fee(0n)
  const rate = Number(fee(SAMPLE) - fixed) / Number(SAMPLE)
  const percent = `${(rate * 100).toLocaleString('en-US', { maximumFractionDigits: 3 })}%`
  return fixed > 0n ? `${percent} + ${usdExact(fixed)}` : percent
}

function railRows(terms: Terms, into: string): Row[] {
  return offeredRails(NIMBUS_GATEWAY_TOKEN).map((rail) => {
    const read = terms[rail]
    const fee = read ? `${railFee(read)} per payment` : 'reading…'
    return [`Privacy service to ${into}`, RAILS[rail].name, rail === 'magicblock' ? `${fee}, one transfer` : fee]
  })
}

export function Fees({ account, pool: { live }, visible }: { account: AccountName; pool: Pool; visible: boolean }) {
  const [terms, setTerms] = useState<Terms>({})
  const [takers, setTakers] = useState<Record<string, number>>({})
  const markets = live?.pool.markets.filter((market) => market.enabled)
  const books = markets?.map((market) => `${market.symbol}:${market.phoenixMarket}`).join()

  useEffect(() => {
    if (!visible) return
    let current = true
    const keep = (key: keyof Terms) => (read: RailTerms) => current && setTerms((now) => ({ ...now, [key]: read }))
    for (const rail of offeredRails(NIMBUS_GATEWAY_TOKEN)) RAILS[rail].terms(recipient, 'USDC').then(keep(rail), () => {})
    RAILS['privacy-cash'].terms(recipient, 'SOL').then(keep('gas'), () => {})
    return () => {
      current = false
    }
  }, [visible])

  useEffect(() => {
    if (!visible || !markets) return
    let current = true
    for (const { symbol, phoenixMarket } of markets) {
      phoenixTakerFeeMicro(phoenixMarket).then((micro) => current && setTakers((now) => ({ ...now, [symbol]: micro })), () => {})
    }
    return () => {
      current = false
    }
  }, [visible, books])

  const pool = live?.pool
  const flat = (value: bigint | undefined) => (value === undefined ? 'reading…' : value === 0n ? 'free' : usdExact(value))
  const sol0 = live && pool?.markets.find((market) => market.symbol === 'SOL')
  const solData = sol0 && live.markets.get(sol0.index)
  const setup = live && solData ? setupFee(live.pool, live.user ?? null, solData, true, live.lamportsPerByte) : undefined
  const gas = terms.gas ? `${sol(grossFor(GAS, terms.gas.fee) - GAS)} fee on the 0.01 SOL; the rest of the 0.03–0.05 SOL deposit stays in Privacy Cash` : 'reading…'

  const into: Row[] = [
    ['Your wallet into a privacy service', 'Solana', 'network fee in SOL'],
    ...offeredRails(NIMBUS_GATEWAY_TOKEN).map((rail): Row => ['SOL your wallet pays the service', RAILS[rail].name, RAIL_SOL[rail]]),
    ...railRows(terms, 'your private account'),
  ]
  const out: Row[] = [
    ['SOL for the exit, when your private account has under 0.005', 'Privacy Cash', gas],
    ...railRows(terms, 'a fresh wallet'),
  ]
  const trading: Row[] = [
    ['Into the pool', 'shhh pool', flat(pool?.depositFee)],
    ['First deposit only: rent for your pool account and its USDC account', 'shhh pool', setup === undefined ? 'reading…' : setup === 0n ? 'already paid' : usdExact(setup)],
    ['Each order', 'shhh pool', flat(pool?.orderFee)],
    ['Each fill', 'shhh pool', pool ? `${bps(pool.feeBps)} of the fill` : 'reading…'],
    ['Each fill', 'Phoenix', markets?.length ? markets.map(({ symbol }) => `${symbol} ${takers[symbol] === undefined ? '…' : bps(takers[symbol] / 100)}`).join(', ') + ' taker fee, from your collateral' : 'reading…'],
    ['Funding', 'Phoenix', "paid or received at Phoenix's rate on your position"],
    ['Liquidation', 'shhh pool', pool ? pool.markets.filter((market) => market.enabled).map((market) => `${market.symbol} ${bps(market.liqFeeBps)}`).join(', ') + ' of the closed size' : 'reading…'],
    ['Out of the pool', 'shhh pool', pool ? `${flat(pool.withdrawFee)}${pool.insurance < 0n ? `, plus a share of the ${usd(-pool.insurance)} shortfall` : ''}` : 'reading…'],
    ['Network fees and rent for pool transactions', 'our sponsor', 'paid for you, covered by the pool fees above'],
  ]
  const predictions: Row[] = [
    ['Account set-up on your first bet', 'our sponsor', 'free'],
    ['USDC into CASH, and back', 'Jupiter (Manifest)', 'no platform fee; the price includes the venue fee, up to 0.5% slippage'],
    ['Buying or selling a bet', 'World', `no platform fee (we refuse orders with one); you pay World's ask, up to ${bps(MAX_TRADE_SLIPPAGE_BPS)} slippage`],
    ['Network fees', 'our predictions sponsor', 'paid for you'],
  ]

  return (
    <section className="panel fees">
      <div className="panel-head">
        <h2>Every fee</h2>
        <span className="hint">Read live from each program and service</span>
      </div>
      <div className="panel-body">
        <FeeTable title="Adding money" rows={into} />
        <FeeTable title={account === 'trading' ? 'Trading' : 'Predicting'} rows={account === 'trading' ? trading : predictions} />
        <FeeTable title="Taking money out" rows={out} />
        <p className="hint">Each payment from a privacy service pays its fee, so Quietly (5 payments) costs more than Quickly (1). What stays in a service under a plan isn't a fee: withdraw it later.</p>
      </div>
    </section>
  )
}

function FeeTable({ title, rows }: { title: string; rows: Row[] }) {
  return (
    <div className="table-scroll">
      <table>
        <thead>
          <tr>
            <th>{title}</th>
            <th>Charged by</th>
            <th className="end">Fee</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([step, who, fee], i) => (
            <tr key={i}>
              <td className="wrap">{step}</td>
              <td>{who}</td>
              <td className="end wrap">{fee}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
