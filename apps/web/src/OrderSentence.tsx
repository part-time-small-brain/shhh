import { AmountInput } from './AmountInput.tsx'

export type Side = 'buy' | 'sell'
type Props = { side: Side; onSide: (side: Side) => void; spend: string; onSpend: (spend: string) => void; symbol: string | undefined }

export const OrderSentence = ({ side, onSide, spend, onSpend, symbol }: Props) => (
  <h1>
    Go{' '}
    <select aria-label="Direction" value={side} onChange={(event) => onSide(event.target.value as Side)}>
      <option value="buy">long</option>
      <option value="sell">short</option>
    </select>{' '}
    <label htmlFor="spend">with</label> <AmountInput id="spend" value={spend} onChange={onSpend} /> of {symbol}.
  </h1>
)
