import { parseAmount } from './format.ts'

const USDC_DECIMALS = 6

export function amountProblem(text: string): string | undefined {
  if (!text) return 'Type an amount.'
  return parseAmount(text, USDC_DECIMALS) ? undefined : 'Enter an amount in dollars, like 40 or 40.50.'
}

// a comma becomes a dot: dropping it would turn 40,5 into 405
export function typedAmount(text: string, before: string): string {
  const amount = text.replace(/[\s$]|usdc/gi, '').replace(',', '.')
  return /^\d{0,9}(\.\d{0,6})?$/.test(amount) ? amount : before
}

export function AmountInput({ id, label, value, disabled = false, onChange }: { id: string; label?: string; value: string; disabled?: boolean; onChange: (value: string) => void }) {
  return (
    <span className={value ? 'amount' : 'amount empty'}>
      $
      <input
        id={id}
        aria-label={label}
        inputMode="decimal"
        autoComplete="off"
        value={value}
        disabled={disabled}
        aria-invalid={value !== '' && amountProblem(value) !== undefined}
        style={{ width: `${Math.min(12, Math.max(1, value.length)) * 0.53 + 0.08}em` }}
        spellCheck={false}
        onChange={({ target }) => {
          const next = typedAmount(target.value, value)
          const caret = (target.selectionStart ?? 0) - (target.value.length - next.length)
          if (next !== target.value) requestAnimationFrame(() => target.setSelectionRange(caret, caret))
          onChange(next)
        }}
      />
    </span>
  )
}
