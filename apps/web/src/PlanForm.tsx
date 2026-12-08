import { type Chunk, planFunding, type PrivacyLevel, type RailTerms } from '@shhh/core'
import { planMagicBlock, type RailId } from '@shhh/rails'
import { useEffect } from 'react'
import { typedAmount } from './AmountInput.tsx'
import { parseAmount, usd } from './format.ts'
import { PAYS_OUT_ITSELF } from './plans.ts'
import { PlanPreview } from './PlanPreview.tsx'
import { LEVELS, spacing } from './railCopy.ts'
import { RAILS } from './rails.ts'
import type { usePlans } from './usePlans.ts'

const PREVIEW_WAIT_MS = 400

const planChunks = (rail: RailId, deposit: bigint, level: PrivacyLevel, terms: RailTerms): Chunk[] =>
  rail === 'magicblock' ? planMagicBlock(deposit, level) : planFunding(deposit, level, terms)

type Props = {
  flow: ReturnType<typeof usePlans>
  busy: boolean
  rail: RailId
  levels?: readonly PrivacyLevel[]
  amount: string
  onAmount: (amount: string) => void
  level: PrivacyLevel
  onLevel: (level: PrivacyLevel) => void
  from?: string
  canPreview?: (deposit: bigint) => boolean
  canStart?: boolean
}

export function PlanForm({ flow, busy, rail, levels, amount, onAmount, level, onLevel, from, canPreview = () => true, canStart = true }: Props) {
  const { ready, draft } = flow
  const deposit = parseAmount(amount, 6)
  const previewable = ready && !draft && deposit !== undefined && canPreview(deposit)

  const preview = () => deposit !== undefined && flow.preview(rail, deposit, (terms) => planChunks(rail, deposit, level, terms))

  useEffect(() => {
    if (!previewable || busy) return
    const timer = setTimeout(preview, PREVIEW_WAIT_MS)
    return () => clearTimeout(timer)
  }, [previewable, deposit, level, rail])
  return (
    <>
      <div className="field">
        <input
          placeholder="USDC amount"
          value={amount}
          disabled={busy}
          onChange={(event) => {
            onAmount(typedAmount(event.target.value, amount))
            flow.clearDraft()
          }}
        />
        <div className="row">
          {LEVELS.filter((option) => !levels || levels.includes(option.level)).map((option) => (
            <button
              key={option.level}
              className={option.level === level ? 'selected' : ''}
              disabled={busy}
              onClick={() => {
                onLevel(option.level)
                flow.clearDraft()
              }}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>
      <p className="hint">
        {spacing(rail, level)}. {PAYS_OUT_ITSELF[rail] ? 'You can close this tab once it starts.' : 'Closing this tab pauses the payments until you come back.'}
      </p>
      {previewable && !busy && flow.status && (
        <button className="secondary" onClick={preview}>
          Try again
        </button>
      )}
      {draft && (
        <>
          <PlanPreview plan={draft} />
          <button disabled={busy || !ready || !canStart} onClick={() => flow.start(draft)}>
            Deposit {usd(draft.deposit)}
            {from && ` from ${from}`} into {RAILS[draft.rail].name}
          </button>
        </>
      )}
    </>
  )
}
