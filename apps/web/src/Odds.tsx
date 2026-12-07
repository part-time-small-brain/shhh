import { chance, percent, type WorldMarket } from './world.ts'

export function Odds({ market }: { market: WorldMarket | undefined }) {
  const odds = market && chance(market)
  return (
    <aside className={market ? 'odds' : 'odds none'}>
      <div className="hundred" aria-hidden="true">
        {Array.from({ length: 100 }, (_, i) => (
          <i key={i} className={odds !== undefined && i < Math.round(odds * 100) ? 'in' : ''} style={{ transitionDelay: `${i * 6}ms` }} />
        ))}
      </div>
      <div className="caption" aria-live="polite">
        <strong>{odds === undefined ? '?' : percent(odds)}</strong>
        <p>{market ? `is what the market gives ${market.yesSubTitle || 'yes'}.` : 'Pick a question to see what the market thinks.'}</p>
      </div>
    </aside>
  )
}
