import { CASH_MINT, SMALLEST_SWAP, SWAP_FEE, USDC_MINT } from '@shhh/sdk'
import type { Address, TransactionPartialSigner } from '@solana/kit'
import { useState } from 'react'
import { amountProblem, typedAmount } from './AmountInput.tsx'
import { errorText, parseAmount, usd } from './format.ts'
import { useOffer } from './useOffer.ts'
import { accept, type holdings, type Offer, quoteSwap } from './world.ts'

type Money = Awaited<ReturnType<typeof holdings>>

type Props = { alias: TransactionPartialSigner; sponsor: Address; money: Money | undefined; visible: boolean; onDone: () => void }

export function Swap({ alias, sponsor, money, visible, onDone }: Props) {
  const [intoCash, setIntoCash] = useState(false)
  const [amount, setAmount] = useState('')
  const [status, setStatus] = useState<string>()
  const [busy, setBusy] = useState(false)
  const from = intoCash ? 'USDC' : 'CASH'
  const to = intoCash ? 'CASH' : 'USDC'
  const held = money ? (intoCash ? money.usdc : money.cash) : 0n
  const spend = parseAmount(amount, 6)

  async function step(label: string, work: () => Promise<void>) {
    setBusy(true)
    setStatus(`${label}…`)
    try {
      await work()
    } catch (error) {
      setStatus(`${label} failed: ${errorText(error)}`)
    } finally {
      setBusy(false)
    }
  }

  const take = (taken: Offer) =>
    step('Swapping', async () => {
      // an amount left in place would offer the same swap again at once
      setAmount('')
      await accept(taken, alias)
      setStatus(`Swapped ${usd(taken.pays)} ${from} for ${to}.`)
      onDone()
    })

  const problem =
    amount === ''
      ? undefined
      : (amountProblem(amount) ??
        (spend! < SMALLEST_SWAP ? 'Swap more than $0.02.' : money && spend! > held ? `You have ${usd(held)} ${from}.` : undefined))
  const ready = visible && !busy && money && spend && !problem
  const inputMint = intoCash ? USDC_MINT : CASH_MINT
  const { offer, error, retry } = useOffer(ready ? `${inputMint}:${spend}` : undefined, alias, sponsor, (address, payer) => quoteSwap(address, payer, inputMint, spend!))

  return (
    <div className="move">
      <div className="seg" role="group" aria-label="Direction">
        {[false, true].map((option) => (
          <button
            key={String(option)}
            aria-pressed={intoCash === option}
            disabled={busy}
            onClick={() => setIntoCash(option)}
          >
            {option ? 'USDC to CASH' : 'CASH to USDC'}
          </button>
        ))}
      </div>
      <label className="box">
        <span>{from} to swap</span>
        <input
          inputMode="decimal"
          placeholder="0.00"
          value={amount}
          disabled={busy}
          onChange={(event) => {
            setAmount(typedAmount(event.target.value, amount))
            setStatus(undefined)
          }}
        />
      </label>
      <dl className="kv">
        <div>
          <dt>You hold</dt>
          <dd>{money ? `${usd(held)} ${from}` : '–'}</dd>
        </div>
        <div>
          <dt>Route</dt>
          <dd>Jupiter</dd>
        </div>
        <div>
          <dt>Fee, network included</dt>
          <dd>{usd(SWAP_FEE)}</dd>
        </div>
        {offer && (
          <>
            <div>
              <dt>You pay</dt>
              <dd>
                {usd(offer.pays)} {from}
              </dd>
            </div>
            <div>
              <dt>Venue fee and price impact</dt>
              <dd>{usd(offer.pays > offer.gets ? offer.pays - offer.gets : 0n)}</dd>
            </div>
            <div className="total">
              <dt>You get, at least {usd(offer.atLeast)}</dt>
              <dd>
                {usd(offer.gets)} {to}
              </dd>
            </div>
          </>
        )}
      </dl>
      {(problem ?? error) && <p className="hint">{problem ?? error}</p>}
      {offer ? (
        <button className="wide hot" disabled={busy} onClick={() => void take(offer)}>
          Swap {usd(offer.pays)} {from}
        </button>
      ) : (
        <button className="wide" disabled={!error} onClick={retry}>
          {error ? 'Try again' : ready ? 'Getting the price…' : 'Swap'}
        </button>
      )}
      {status && (
        <p className="status" aria-live="polite">
          {status}
        </p>
      )}
    </div>
  )
}
