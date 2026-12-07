import type { PrivacyLevel } from '@shhh/core'
import type { RailId } from '@shhh/rails'
import type { Connection } from '@solana/web3.js'
import { useEffect, useMemo, useState } from 'react'
import { SERVER_URL } from './config.ts'
import { usd, usdUp } from './format.ts'
import { FUND_LEVELS } from './plans.ts'
import { type Plan, type Quote, readQuote } from './quote.ts'
import { RailLogo } from './RailLogo.tsx'
import { RAILS } from './rails.ts'

const EXTRA_FEE: Partial<Record<RailId, string>> = { magicblock: ' + 0.0045 SOL' }

type Offer = { fee: bigint; crowd: number | undefined }
type Props = {
  name: string
  offered: RailId[]
  picked: RailId
  onPick: (rail: RailId) => void
  deposit: bigint
  onQuote: (quote: Quote) => void
  speed: PrivacyLevel
  recipient: Connection
  planFor: (quote: Quote, deposit: bigint, speed: PrivacyLevel) => Plan | string
  offerOf: (plan: Plan, deposit: bigint) => Offer
}

const compact = (dollars: number) => dollars.toLocaleString('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumSignificantDigits: 3 })

async function readPools(): Promise<Partial<Record<RailId, number>>> {
  const response = await fetch(`${SERVER_URL}/tvl`)
  if (!response.ok) throw new Error('pool sizes unavailable')
  return (await response.json()) as Partial<Record<RailId, number>>
}

export function RailChoice({ name, offered, picked, onPick, deposit, onQuote, speed, recipient, planFor, offerOf }: Props) {
  const [quotes, setQuotes] = useState<Partial<Record<RailId, Quote>>>({})
  const [pools, setPools] = useState<Partial<Record<RailId, number>>>({})

  useEffect(() => {
    readPools().then(setPools, () => {})
    for (const rail of offered) {
      readQuote(rail, recipient, 'USDC')
        .catch(() => readQuote(rail, recipient, 'USDC', false))
        .then((quote) => {
          onQuote(quote)
          setQuotes((now) => ({ ...now, [rail]: quote }))
        }, () => {})
    }
  }, [])

  const offers = useMemo(() => {
    const planned = offered.flatMap((rail) => {
      const quote = quotes[rail]
      const plan = quote && planFor(quote, deposit, FUND_LEVELS[rail].includes(speed) ? speed : 'fast')
      return plan ? [[rail, typeof plan === 'object' ? offerOf(plan, deposit) : plan] as const] : []
    })
    return new Map<RailId, Offer | string>(planned)
  }, [quotes, deposit, speed])

  return (
    <fieldset>
      <legend>Privacy service</legend>
      {offered.map((rail) => {
        const found = offers.get(rail)
        const offer = typeof found === 'object' ? found : undefined
        const pool = pools[rail]
        return (
          <label key={rail} className="choice rail">
            <input type="radio" name={name} checked={rail === picked} onChange={() => onPick(rail)} />
            <RailLogo rail={rail} />
            <strong>
              {RAILS[rail].name}
              {rail === 'privacy-cash' && <small>Recommended</small>}
            </strong>
            <span className="note">{offer ? `${usdUp(offer.fee)}${EXTRA_FEE[rail] ?? ''} fee` : found ? 'Amount too small' : ''}</span>
            <span className="more">{[pool !== undefined && `${compact(pool)} USDC pool`, offer?.crowd !== undefined && `hides among ${offer.crowd}`].filter(Boolean).join(', ')}</span>
          </label>
        )
      })}
      <p className="through">
        Fees for {usd(deposit)}. Pool sizes from{' '}
        <a href="https://www.shieldedsol.com" target="_blank" rel="noreferrer">
          Shielded Sol
        </a>
        .
      </p>
    </fieldset>
  )
}
