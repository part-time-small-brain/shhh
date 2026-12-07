import { useEffect, useState } from 'react'
import { SERVER_URL } from './config.ts'
import { refreshEvery } from './plans.ts'

type Candle = { time: number; open: number; high: number; low: number; close: number }
export type PriceLine = { label: string; price: number; kind: 'mark' | 'entry' | 'liquidation' }

const REFRESH_MS = 30_000
const WIDTH = 960
const HEIGHT = 520

async function readCandles(symbol: string): Promise<Candle[]> {
  const response = await fetch(`${SERVER_URL}/candles?symbol=${symbol}`)
  if (!response.ok) throw new Error(`candles unavailable (${response.status})`)
  return (await response.json()) as Candle[]
}

const dollars = (value: number) => value.toLocaleString('en-US', { style: 'currency', currency: 'USD' })

export function Chart({ symbol, lines }: { symbol: string; lines: PriceLine[] }) {
  const [candles, setCandles] = useState<Candle[] | null>()
  useEffect(() => {
    setCandles(undefined)
    return refreshEvery(() => readCandles(symbol), REFRESH_MS, (next) => setCandles((shown) => next ?? shown ?? null))
  }, [symbol])

  if (candles === undefined) return null
  if (!candles?.length) return <p className="no-chart">No price history right now.</p>
  const high = Math.max(...candles.map((candle) => candle.high))
  const low = Math.min(...candles.map((candle) => candle.low))
  const margin = (high - low) * 0.12 || high * 0.01
  const top = high + margin
  const bottom = low - margin
  const y = (price: number) => ((top - price) / (top - bottom)) * HEIGHT
  const step = WIDTH / candles.length
  const now: PriceLine = { label: 'Now', price: candles.at(-1)!.close, kind: 'mark' }
  const shown = (lines.length ? lines : [now]).filter(({ price }) => price < top && price > bottom)

  return (
    <div className="chart">
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" role="img" aria-label={`${symbol} over the last 24 hours, between ${dollars(low)} and ${dollars(high)}`}>
        {candles.map(({ time, open, high: most, low: least, close }, i) => {
          const x = (i + 0.5) * step
          return (
            <g key={time} className={close >= open ? 'up' : 'down'}>
              <line x1={x} x2={x} y1={y(most)} y2={y(least)} />
              <rect x={x - step * 0.34} width={step * 0.68} y={y(Math.max(open, close))} height={Math.max(1.5, Math.abs(y(open) - y(close)))} />
            </g>
          )
        })}
      </svg>
      {shown.map(({ label, price, kind }) => (
        <span key={label} className={kind} style={{ top: `${(y(price) / HEIGHT) * 100}%` }}>
          <b>
            {label} {dollars(price)}
          </b>
        </span>
      ))}
    </div>
  )
}
