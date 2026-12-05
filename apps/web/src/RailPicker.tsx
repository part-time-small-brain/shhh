import type { Level } from '@nameless/core'
import type { RailId } from '@nameless/rails'
import { RAILS } from './rails.ts'

const ORDER: RailId[] = ['privacy-cash', 'cloak', 'nimbus', 'magicblock']
const TRADE_OFF: Record<RailId, { text: string; tone?: Level }> = {
  'privacy-cash': { text: 'Biggest crowd' },
  cloak: { text: 'Cloak learns the link, tiny crowd' },
  nimbus: { text: 'Nimbus learns the link, small crowd' },
  magicblock: { text: 'Always red: amounts match, MagicBlock learns the link', tone: 'red' },
}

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
          id === 'nimbus' && (
            <button key={id} disabled>
              <span className="rail-head">{RAILS[id].name}</span>
              <span className="rail-trade-off">Needs Umbra's gateway token</span>
            </button>
          )
        )
      })}
    </div>
  )
}
