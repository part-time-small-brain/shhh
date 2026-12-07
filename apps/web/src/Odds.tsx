import { useEffect, useState } from 'react'
import { refreshEvery } from './plans.ts'
import { chance, history, percent, type WorldMarket } from './world.ts'

const HISTORY_REFRESH_MS = 60_000
const LEVELS = [100, 75, 50, 25, 0]

const when = (seconds: number) => new Date(seconds * 1000).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

export function Odds({ market, label, visible }: { market: WorldMarket; label: string; visible: boolean }) {
  const [points, setPoints] = useState<[number, number][] | null>()
  useEffect(
    () => (visible ? refreshEvery(() => history(market.ticker), HISTORY_REFRESH_MS, (next) => setPoints((now) => next ?? now ?? null)) : undefined),
    [market.ticker, visible],
  )

  const odds = chance(market)
  const line = points?.length && odds !== undefined ? [...points, [Date.now() / 1000, odds] as [number, number]] : undefined
  const start = line?.[0]?.[0] ?? 0
  const span = (line?.at(-1)?.[0] ?? 0) - start || 1
  const path = line?.map(([at, value], i) => `${i ? 'L' : 'M'}${(((at - start) / span) * 100).toFixed(2)},${((1 - value) * 100).toFixed(2)}`).join('')

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>{label}</h2>
      </div>
      <div className="panel-body">
        <p className="now">
          <strong>{odds === undefined ? '–' : percent(odds)}</strong> chance
        </p>
        <div className="plot">
          {LEVELS.map((level) => (
            <span key={level} style={{ top: `${100 - level}%` }}>
              {level}%
            </span>
          ))}
          {path ? (
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label={`${label}: chance over time`}>
              <path className="area" d={`${path}L100,100L0,100Z`} />
              <path className="line" d={path} vectorEffect="non-scaling-stroke" />
            </svg>
          ) : (
            <p className="hint">{points === undefined ? 'Loading…' : 'No history yet'}</p>
          )}
        </div>
        {path && (
          <p className="hint axis">
            <span>{when(start)}</span>
            <span>Now</span>
          </p>
        )}
      </div>
    </section>
  )
}
