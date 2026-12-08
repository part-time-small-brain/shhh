import { CASH_MINT, SMALLEST_SWAP, SWAP_FEE, USDC_MINT } from '@shhh/sdk'
import type { Address, TransactionPartialSigner } from '@solana/kit'
import { useEffect, useState } from 'react'
import { amountProblem, typedAmount } from './AmountInput.tsx'
import { errorText, parseAmount, usd } from './format.ts'
import { accept, holdings, type Offer, quoteSwap, setUpPredictions } from './world.ts'

const OFFER_MS = 40_000
type Money = Awaited<ReturnType<typeof holdings>>

export function Swap({ alias, sponsor, money, onDone }: { alias: TransactionPartialSigner; sponsor: Address; money: Money | undefined; onDone: () => void }) {
  const [intoCash, setIntoCash] = useState(false)
  const [amount, setAmount] = useState('')
  const [offer, setOffer] = useState<Offer>()
  const [status, setStatus] = useState<string>()
  const [busy, setBusy] = useState(false)
  const from = intoCash ? 'USDC' : 'CASH'
  const to = intoCash ? 'CASH' : 'USDC'
  const held = money ? (intoCash ? money.usdc : money.cash) : 0n
  const spend = parseAmount(amount, 6)

  useEffect(() => {
    if (!offer) return
    const timer = setTimeout(() => setOffer(undefined), OFFER_MS)
    return () => clearTimeout(timer)
  }, [offer])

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

  const quote = () =>
    step('Asking Jupiter for a price', async () => {
      if (!(await holdings(alias.address)).isSetUp) await setUpPredictions(alias, sponsor)
      setOffer(await quoteSwap(alias.address, sponsor, intoCash ? USDC_MINT : CASH_MINT, spend!))
      setStatus(undefined)
    })

  const take = (taken: Offer) =>
    step('Swapping', async () => {
      setOffer(undefined)
      await accept(taken, alias)
      setAmount('')
      setStatus(`Swapped ${usd(taken.pays)} ${from} for ${to}.`)
      onDone()
    })

  const problem =
    amount === ''
      ? undefined
      : (amountProblem(amount) ??
        (spend! < SMALLEST_SWAP ? 'Swap more than $0.02: each swap pays a $0.01 fee.' : money && spend! > held ? `Your predictions account holds ${usd(held)} ${from}.` : undefined))

  return (
    <div className="move">
      <div className="seg" role="group" aria-label="Direction">
        {[false, true].map((option) => (
          <button
            key={String(option)}
            aria-pressed={intoCash === option}
            disabled={busy}
            onClick={() => {
              setIntoCash(option)
              setOffer(undefined)
            }}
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
            setOffer(undefined)
          }}
        />
      </label>
      <dl className="kv">
        <div>
          <dt>{from} you hold</dt>
          <dd>{money ? usd(held) : '–'}</dd>
        </div>
        <div>
          <dt>Route</dt>
          <dd>Jupiter, Manifest only</dd>
        </div>
        <div>
          <dt>Our fee</dt>
          <dd>{`${usd(SWAP_FEE)}, out of the USDC you ${intoCash ? 'swap' : 'get'}`}</dd>
        </div>
        <div>
          <dt>Network fee</dt>
          <dd>paid by our sponsor, out of our fee</dd>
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
      {problem && <p className="hint">{problem}</p>}
      {offer ? (
        <button className="wide hot" disabled={busy} onClick={() => void take(offer)}>
          Swap {usd(offer.pays)} {from}
        </button>
      ) : (
        <button className="wide" disabled={busy || !money || !spend || problem !== undefined} onClick={() => void quote()}>
          See the price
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
