import type { Level } from '@nameless/core'
import type { RailId } from '@nameless/rails'
import { TRADE_OFF, UNAVAILABLE } from './railCopy.ts'
import { RAILS } from './rails.ts'

const ORDER: RailId[] = ['privacy-cash', 'cloak', 'nimbus', 'magicblock']

export function RailPicker<T extends RailId>({
  offered,
  picked,
  onPick,
  disabled,
  notes,
  score,
}: {
  offered: T[]
  picked: T
  onPick: (rail: T) => void
  disabled: boolean
  notes: (rail: T) => string
  score: { rail: RailId; level: Level } | undefined
}) {
  return (
    <div className="rails">
      {ORDER.map((id) => {
        const rail = offered.find((candidate) => candidate === id)
        if (rail) {
          return (
            <button key={id} className={rail === picked ? 'selected' : ''} disabled={disabled} onClick={() => onPick(rail)}>
              <span className="rail-head">
                {RAILS[rail].name}
                {score?.rail === rail && <span className={`badge ${score.level}`}>{score.level}</span>}
              </span>
              <span className={`rail-trade-off ${TRADE_OFF[rail].tone ?? ''}`}>{TRADE_OFF[rail].text}</span>
              <span className="rail-note">{notes(rail)}</span>
            </button>
          )
        }
        return (
          UNAVAILABLE[id] && (
            <button key={id} disabled>
              <span className="rail-head">{RAILS[id].name}</span>
              <span className="rail-trade-off">{UNAVAILABLE[id]}</span>
            </button>
          )
        )
      })}
    </div>
  )
}
