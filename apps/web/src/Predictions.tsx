import { CASH_MINT, USDC_MINT } from '@shhh/sdk'
import type { Address, TransactionPartialSigner } from '@solana/kit'
import { useEffect, useState } from 'react'
import { AmountInput, amountProblem } from './AmountInput.tsx'
import { errorText, parseAmount, usd } from './format.ts'
import { Odds } from './Odds.tsx'
import { refreshEvery } from './plans.ts'
import { StepTitle } from './StepTitle.tsx'
import {
  accept,
  type Bet,
  type Category,
  chance,
  holdings,
  type Offer,
  openBets,
  openEvents,
  percent,
  quoteCashOut,
  quoteTrade,
  setUpPredictions,
  type Side,
  type WorldMarket,
} from './world.ts'

const EVENTS_REFRESH_MS = 60_000
const ACCOUNT_REFRESH_MS = 20_000
// the sponsor co-signs for 90 s, but the quote's blockhash can run out sooner
const OFFER_MS = 40_000
const SHOWN_MARKETS = 4

type Deal = { kind: 'buy' | 'sell' | 'cash-out'; subject: string; offer: Offer }
type Props = { alias: TransactionPartialSigner; sponsor: Address; visible: boolean; onFund: () => void }

const shares = (atoms: bigint) => (Number(atoms / 10_000n) / 100).toLocaleString('en-US')
const closes = (market: WorldMarket) => new Date(market.closeTime * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const atomsOf = (value: string) => BigInt(/^\d+/.exec(value)?.[0] ?? '0')
const outcomeName = (market: WorldMarket, side: Side) => (side === 'yes' ? market.yesSubTitle : market.noSubTitle) || side

export function Predictions({ alias, sponsor, visible, onFund }: Props) {
  const [category, setCategory] = useState<Category>('crypto')
  const [events, setEvents] = useState<Awaited<ReturnType<typeof openEvents>>>()
  const [money, setMoney] = useState<Awaited<ReturnType<typeof holdings>>>()
  const [bets, setBets] = useState<Bet[]>()
  const [picked, setPicked] = useState<{ question: string; market: WorldMarket }>()
  const [side, setSide] = useState<Side>('yes')
  const [stake, setStake] = useState('10')
  const [deal, setDeal] = useState<Deal>()
  const [status, setStatus] = useState<string>()
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setEvents(undefined)
    return visible ? refreshEvery(() => openEvents(category), EVENTS_REFRESH_MS, setEvents) : undefined
  }, [category, visible])
  useEffect(() => (visible ? refreshEvery(() => holdings(alias.address), ACCOUNT_REFRESH_MS, setMoney) : undefined), [alias.address, visible, busy])
  useEffect(() => (visible ? refreshEvery(() => openBets(alias.address), ACCOUNT_REFRESH_MS, setBets) : undefined), [alias.address, visible, busy])
  useEffect(() => {
    if (!deal) return
    const timer = setTimeout(() => setDeal(undefined), OFFER_MS)
    return () => clearTimeout(timer)
  }, [deal])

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

  const quote = (kind: Deal['kind'], subject: string, read: () => Promise<Offer>) =>
    step('Asking for a price', async () => {
      setDeal(undefined)
      if (!(await holdings(alias.address)).isSetUp) await setUpPredictions(alias, sponsor)
      setDeal({ kind, subject, offer: await read() })
      setStatus(undefined)
    })

  const take = ({ subject, offer }: Deal) =>
    step('Sending', async () => {
      setDeal(undefined)
      await accept(offer, alias)
      setStatus(`Done: ${subject}.`)
    })

  const spend = parseAmount(stake, 6)
  const buying = deal?.kind === 'buy' ? deal : undefined
  const other = deal?.kind === 'buy' ? undefined : deal

  return (
    <>
      <div className="trade">
        <main>
          {!picked && (
            <>
              <h1>What happens next?</h1>
              <fieldset className="markets">
                <legend>Kind of question</legend>
                {(['crypto', 'sports'] as const).map((option) => (
                  <label key={option}>
                    <input type="radio" name="category" checked={option === category} onChange={() => setCategory(option)} />
                    {option === 'crypto' ? 'Crypto' : 'Sports'}
                  </label>
                ))}
              </fieldset>
              <div className="questions" tabIndex={0} role="region" aria-label="Open questions">
                {!events && <p className="hint">Loading open questions…</p>}
                {events?.length === 0 && <p className="hint">Nothing open here right now.</p>}
                {events?.map(({ event, markets }) => (
                  <section key={event.ticker}>
                    <h3>{event.title}</h3>
                    {markets.slice(0, SHOWN_MARKETS).map((market) => (
                      <Question key={market.ticker} market={market} alone={markets.length === 1} onPick={() => setPicked({ question: event.title, market })} />
                    ))}
                    {markets.length > SHOWN_MARKETS && (
                      <details>
                        <summary>{markets.length - SHOWN_MARKETS} more</summary>
                        {markets.slice(SHOWN_MARKETS).map((market) => (
                          <Question key={market.ticker} market={market} alone={false} onPick={() => setPicked({ question: event.title, market })} />
                        ))}
                      </details>
                    )}
                  </section>
                ))}
              </div>
            </>
          )}
          {picked && (
            <>
              <div className="foot">
                <button
                  className="link"
                  disabled={busy}
                  onClick={() => {
                    setPicked(undefined)
                    setDeal(undefined)
                  }}
                >
                  All questions
                </button>
                <StepTitle>
                  Put{' '}
                  <AmountInput
                    id="stake"
                    label="Dollars to bet"
                    value={stake}
                    onChange={(value) => {
                      setStake(value)
                      setDeal(undefined)
                    }}
                  />{' '}
                  on{' '}
                  <select
                    aria-label="Outcome"
                    value={side}
                    onChange={(event) => {
                      setSide(event.target.value as Side)
                      setDeal(undefined)
                    }}
                  >
                    <option value="yes">{outcomeName(picked.market, 'yes')}</option>
                    <option value="no">{outcomeName(picked.market, 'no')}</option>
                  </select>
                  .
                </StepTitle>
                <p>
                  <strong>{picked.question}</strong>
                  <br />
                  Closes {closes(picked.market)}.
                </p>
              </div>
              <div className="foot">
                {buying ? (
                  <p>
                    You pay {usd(buying.offer.pays)} for {shares(buying.offer.gets)} shares, at least {shares(buying.offer.atLeast)}. Each pays $1 if you're right and nothing if
                    you're not.
                  </p>
                ) : (
                  <p>
                    {amountProblem(stake) ??
                      (money && spend && spend > money.usdc ? `Your predictions account has ${usd(money.usdc)}.` : "Next you'll see World's price before you sign.")}
                  </p>
                )}
                {money && spend && spend > money.usdc ? (
                  <button className="wide" onClick={onFund}>
                    Add money
                  </button>
                ) : buying ? (
                  <button className="wide hot" disabled={busy} onClick={() => void take(buying)}>
                    Bet {usd(buying.offer.pays)}
                  </button>
                ) : (
                  <button
                    className="wide"
                    disabled={busy || !money || !spend}
                    onClick={() => {
                      const { yesMint, noMint } = picked.market.accounts[CASH_MINT]!
                      const mint = side === 'yes' ? yesMint : noMint
                      void quote('buy', `bet on ${outcomeName(picked.market, side)}`, () => quoteTrade(alias.address, sponsor, USDC_MINT, mint, spend!))
                    }}
                  >
                    See the price
                  </button>
                )}
              </div>
            </>
          )}
          {status && (
            <p className="status" aria-live="polite">
              {status}
            </p>
          )}
        </main>
        <Odds market={picked?.market} />
      </div>

      <div className="page">
        <section>
          <h2>Your bets.</h2>
          {bets?.length === 0 && <p className="hint">Nothing open.</p>}
          {!bets && <p className="hint">Loading…</p>}
          {bets && bets.length > 0 && (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Question</th>
                    <th>Your side</th>
                    <th>Shares</th>
                    <th>Paid</th>
                    <th>Worth now</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {bets.map((bet) => (
                    <tr key={bet.outcomeMint}>
                      <td className="wrap">{bet.marketTitle}</td>
                      <td>{bet.outcome === 'yes' ? 'Yes' : 'No'}</td>
                      <td>{shares(atomsOf(bet.size))}</td>
                      <td>{usd(atomsOf(bet.costBasisUsd))}</td>
                      <td>{bet.marketValueUsd ? usd(atomsOf(bet.marketValueUsd)) : '–'}</td>
                      <td className="end">
                        {bet.status === 'active' ? (
                          <button
                            className="secondary small"
                            disabled={busy}
                            onClick={() => void quote('sell', `sold ${bet.marketTitle}`, () => quoteTrade(alias.address, sponsor, bet.outcomeMint, USDC_MINT, atomsOf(bet.size)))}
                          >
                            Sell
                          </button>
                        ) : (
                          <span className="hint">{bet.status === 'determined' ? 'Settling' : 'No buyers now'}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
      <div className="night">
        <section className="page split">
          <h2>Your money.</h2>
          <div>
            <dl className="stats">
              <div>
                <dt>In your predictions account</dt>
                <dd>{money ? usd(money.usdc) : '–'}</dd>
              </div>
              <div>
                <dt>Winnings, paid in CASH</dt>
                <dd>{money ? usd(money.cash) : '–'}</dd>
              </div>
            </dl>
            {money && money.cash > 0n && (
              <button disabled={busy} onClick={() => void quote('cash-out', 'winnings turned into USDC', () => quoteCashOut(alias.address, sponsor, money.cash))}>
                Turn winnings into USDC
              </button>
            )}
            {other && (
              <div className="warn">
                <p>
                  {other.kind === 'sell' ? `Sell ${shares(other.offer.pays)} shares` : `Swap ${usd(other.offer.pays)} of CASH`} for {usd(other.offer.gets)}, at least{' '}
                  {usd(other.offer.atLeast)}.
                </p>
                <button disabled={busy} onClick={() => void take(other)}>
                  {other.kind === 'sell' ? 'Sell' : 'Swap'}
                </button>
              </div>
            )}
            <p className="hint">
              Everyone can see this account's bets, not whose it is. World, its router and Jupiter see the account and each trade, never your wallet. Our RPC provider can tell that
              this and your trading account are used together. World pays winners on its own after a question settles.
            </p>
          </div>
        </section>
      </div>
    </>
  )
}

function Question({ market, alone, onPick }: { market: WorldMarket; alone: boolean; onPick: () => void }) {
  return (
    <button className="question" onClick={onPick}>
      <span>{alone ? `Closes ${closes(market)}` : market.yesSubTitle || market.title}</span>
      <strong>{percent(chance(market)!)}</strong>
    </button>
  )
}
