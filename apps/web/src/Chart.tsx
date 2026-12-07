import { useEffect, useState } from 'react'
import { SERVER_URL } from './config.ts'
import { refreshEvery } from './plans.ts'

export type Candle = { time: number; open: number; high: number; low: number; close: number }
export type PriceLine = { label: string; price: number; kind: 'mark' | 'entry' | 'liquidation' }

const REFRESH_MS = 30_000
const WIDTH = 1000
const HEIGHT = 1000
const AXIS_STEPS = 6

async function readCandles(symbol: string): Promise<Candle[] | null> {
  const response = await fetch(`${SERVER_URL}/candles?symbol=${encodeURIComponent(symbol)}`)
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`candles unavailable (${response.status})`)
  return (await response.json()) as Candle[]
}

export function useCandles(symbols: readonly string[]): Record<string, Candle[] | null> {
  const [candles, setCandles] = useState<Record<string, Candle[] | null>>({})
  const key = symbols.join(',')
  useEffect(() => {
    const wanted = key ? key.split(',') : []
    return refreshEvery(
      () => Promise.all(wanted.map((symbol) => readCandles(symbol).catch(() => undefined))),
      REFRESH_MS,
      (next) => setCandles((shown) => Object.fromEntries(wanted.map((symbol, i) => [symbol, next?.[i] ?? shown[symbol] ?? null]))),
    )
  }, [key])
  return candles
}

export const dollars = (value: number) => value.toLocaleString('en-US', { style: 'currency', currency: 'USD' })

function axis(bottom: number, top: number): number[] {
  const rough = (top - bottom) / AXIS_STEPS
  const power = 10 ** Math.floor(Math.log10(rough))
  const step = [1, 2, 5, 10].map((factor) => factor * power).find((candidate) => candidate >= rough) ?? rough
  const levels = []
  for (let level = Math.ceil(bottom / step) * step; level < top; level += step) levels.push(level)
  return levels
}

export function Chart({ symbol, candles, lines }: { symbol: string; candles: Candle[] | null | undefined; lines: PriceLine[] }) {
  if (candles === undefined) return <div className="chart" />
  if (!candles?.length) return <p className="chart no-chart">No price history for {symbol} right now.</p>
  const high = Math.max(...candles.map((candle) => candle.high))
  const low = Math.min(...candles.map((candle) => candle.low))
  const margin = (high - low) * 0.12 || high * 0.01
  const top = high + margin
  const bottom = low - margin
  const y = (price: number) => ((top - price) / (top - bottom)) * HEIGHT
  const at = (price: number) => ({ top: `${(y(price) / HEIGHT) * 100}%` })
  const step = WIDTH / candles.length
  const now: PriceLine = { label: 'Now', price: candles.at(-1)!.close, kind: 'mark' }
  const shown = (lines.length ? lines : [now]).filter(({ price }) => price < top && price > bottom)
  const levels = axis(bottom, top)

  return (
    <div className="chart">
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" role="img" aria-label={`${symbol} over the last 24 hours, between ${dollars(low)} and ${dollars(high)}`}>
        {levels.map((level) => (
          <line key={level} className="grid" x1={0} x2={WIDTH} y1={y(level)} y2={y(level)} />
        ))}
        {candles.map(({ time, open, high: most, low: least, close }, i) => {
          const x = (i + 0.5) * step
          return (
            <g key={time} className={close >= open ? 'up' : 'down'}>
              <line x1={x} x2={x} y1={y(most)} y2={y(least)} />
              <rect x={x - step * 0.34} width={step * 0.68} y={y(Math.max(open, close))} height={Math.max(2, Math.abs(y(open) - y(close)))} />
            </g>
          )
        })}
      </svg>
      <div className="axis" aria-hidden="true">
        {levels.map((level) => (
          <span key={level} style={at(level)}>
            {level.toLocaleString('en-US', { maximumFractionDigits: 2 })}
          </span>
        ))}
      </div>
      {shown.map(({ label, price, kind }) => (
        <span key={label} className={`line ${kind}`} style={at(price)}>
          <b>{label}</b>
          <i>{dollars(price)}</i>
        </span>
      ))}
    </div>
  )
}
