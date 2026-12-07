import { parseAmount } from './format.ts'

const USDC_DECIMALS = 6

export function amountProblem(text: string): string | undefined {
  if (!text) return 'Type an amount.'
  if (text.includes(',')) return 'Use a dot for cents, and no commas.'
  return parseAmount(text, USDC_DECIMALS) ? undefined : 'Enter an amount in dollars, like 40 or 40.50.'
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
        onChange={(event) => onChange(event.target.value)}
      />
    </span>
  )
}
