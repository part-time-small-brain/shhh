import { CASH_MINT } from '@shhh/sdk'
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
  localTime,
  rulesText,
  type Offer,
  openBets,
  openEvents,
  percent,
  placeBet,
  quoteSwap,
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

type Deal = { kind: 'buy' | 'sell' | 'cash-out'; subject: string; offer: Offer; mint?: Address }
type Props = { alias: TransactionPartialSigner | undefined; sponsor: Address; visible: boolean; onConnect: () => void; onPortfolio: () => void }

const shares = (atoms: bigint) => (Number(atoms / 10_000n) / 100).toLocaleString('en-US')
const closes = (market: WorldMarket) => localTime(market.closeTime)
const atomsOf = (value: string) => BigInt(/^\d+/.exec(value)?.[0] ?? '0')
const SIDES = { yes: 'Yes', no: 'No' }
const DONE = { buy: 'Bet placed', sell: 'Sold', 'cash-out': 'Now in USDC' }

export function Predictions({ alias, sponsor, visible, onConnect, onPortfolio }: Props) {
  const [category, setCategory] = useState<Category>('crypto')
  const [events, setEvents] = useState<Awaited<ReturnType<typeof openEvents>>>()
  const [money, setMoney] = useState<Awaited<ReturnType<typeof holdings>>>()
  const [bets, setBets] = useState<Bet[]>()
  const [picked, setPicked] = useState<{ question: string; market: WorldMarket }>()
  const [side, setSide] = useState<Side>('yes')
  const [stake, setStake] = useState('')
  const [deal, setDeal] = useState<Deal>()
  const [status, setStatus] = useState<string>()
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setEvents(undefined)
    return visible
      ? refreshEvery(
          () => openEvents(category),
          EVENTS_REFRESH_MS,
          (next) => next && setEvents(next),
        )
      : undefined
  }, [category, visible])
  useEffect(
    () =>
      visible && alias
        ? refreshEvery(
            () => holdings(alias.address),
            ACCOUNT_REFRESH_MS,
            (next) => next && setMoney(next),
          )
        : undefined,
    [alias, visible, busy],
  )
  useEffect(
    () =>
      visible && alias
        ? refreshEvery(
            () => openBets(alias.address),
            ACCOUNT_REFRESH_MS,
            (next) => next && setBets(next),
          )
        : undefined,
    [alias, visible, busy],
  )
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

  const quote = (kind: Deal['kind'], subject: string, read: (alias: Address) => Promise<Offer>, mint?: Address) =>
    step('Asking for a price', async () => {
      if (!alias) return
      setDeal(undefined)
      if (!(await holdings(alias.address)).isSetUp) await setUpPredictions(alias, sponsor)
      setDeal({ kind, subject, offer: await read(alias.address), ...(mint && { mint }) })
      setStatus(undefined)
    })

  const take = ({ kind, subject, offer, mint }: Deal) =>
    step('Sending', async () => {
      setDeal(undefined)
      if (!alias) return
      const moved = mint ? await placeBet(alias, sponsor, mint, offer) : await accept(offer, alias)
      if (moved && mint) {
        setDeal({ kind, subject, offer: moved, mint })
        return setStatus('The price moved, so nothing was bet. Here is the new one.')
      }
      setStatus(`${DONE[kind]}: ${subject}.`)
    })

  const listed = events ? events.flatMap((open) => open.markets).find(({ ticker }) => ticker === picked?.market.ticker) : picked?.market
  const market = listed ?? picked?.market
  const spend = parseAmount(stake, 6)
  const buying = deal?.kind === 'buy' ? deal : undefined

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
          {picked && market && (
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
                    disabled={busy}
                    onChange={(value) => {
                      setStake(value)
                      setDeal(undefined)
                    }}
                  />{' '}
                  on{' '}
                  <select
                    aria-label="Outcome"
                    value={side}
                    disabled={busy}
                    onChange={(event) => {
                      setSide(event.target.value as Side)
                      setDeal(undefined)
                    }}
                  >
                    <option value="yes">Yes</option>
                    <option value="no">No</option>
                  </select>
                  .
                </StepTitle>
                <p>
                  <strong>{picked.question}</strong>
                  <br />
                  {market.yesSubTitle && `Yes means: ${market.yesSubTitle}. `}Closes {closes(market)}.
                </p>
                <details>
                  <summary>How it settles</summary>
                  <p>{rulesText(market)}</p>
                </details>
              </div>
              <div className="foot">
                {buying ? (
                  <p>
                    You pay {usd(buying.offer.pays)} for {shares(buying.offer.gets)} {buying.subject} shares, at least {shares(buying.offer.atLeast)}. Each pays $1 if you're right
                    and nothing if you're not. A cancelled question can pay both sides a part.
                  </p>
                ) : (
                  <p>
                    {(listed ? amountProblem(stake) : "World isn't listing this question right now.") ??
                      (money && spend && spend > money.usdc + money.cash
                        ? `Your predictions account has ${usd(money.usdc + money.cash)}.`
                        : `Next you'll see World's price before you bet.${money?.isSetUp === false ? ' The first time, this also sets up your account on-chain, which we pay for.' : ''}`)}
                  </p>
                )}
                {!alias ? (
                  <button className="wide hot" onClick={onConnect}>
                    Connect wallet
                  </button>
                ) : buying ? (
                  <button className="wide hot" disabled={busy} onClick={() => void take(buying)}>
                    Bet {usd(buying.offer.pays)} on {buying.subject}
                  </button>
                ) : money && spend && spend > money.usdc + money.cash ? (
                  <button className="wide" onClick={onPortfolio}>
                    Add money
                  </button>
                ) : (
                  <button
                    className="wide"
                    disabled={busy || !money || !spend || !listed}
                    onClick={() => {
                      const { yesMint, noMint } = market.accounts[CASH_MINT]!
                      const mint = side === 'yes' ? yesMint : noMint
                      void quote('buy', SIDES[side], (address) => quoteTrade(address, sponsor, CASH_MINT, mint, spend!), mint)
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
        <Odds market={listed} />
      </div>

      {alias && (
        <>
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
                                onClick={() =>
                                  void quote('sell', `${bet.outcome === 'yes' ? 'Yes' : 'No'} on ${bet.marketTitle}`, (address) =>
                                    quoteTrade(address, sponsor, bet.outcomeMint, CASH_MINT, atomsOf(bet.size)),
                                  )
                                }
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
              {status && <p className="status">{status}</p>}
              {deal?.kind === 'sell' && <Confirm deal={deal} busy={busy} onTake={() => void take(deal)} />}
            </section>
          </div>
          <div className="night">
            <section className="page split">
              <h2>Your money.</h2>
              <div>
                <dl className="stats">
                  <div>
                    <dt>USDC</dt>
                    <dd>{money ? usd(money.usdc) : '–'}</dd>
                  </div>
                  <div>
                    <dt>CASH, from bets and for bets</dt>
                    <dd>{money ? usd(money.cash) : '–'}</dd>
                  </div>
                </dl>
                {money && money.cash > 0n && (
                  <button disabled={busy} onClick={() => void quote('cash-out', 'your CASH', (address) => quoteSwap(address, sponsor, CASH_MINT, money.cash))}>
                    Turn CASH into USDC
                  </button>
                )}
                {deal?.kind === 'cash-out' && <Confirm deal={deal} busy={busy} onTake={() => void take(deal)} />}
                <p className="hint">
                  Everyone can see this account's bets, not whose it is. World, its router and Jupiter see the account and each trade, never your wallet. Our server and our RPC
                  provider can tell that this and your trading account are used together. World trades in CASH, a dollar stablecoin: betting swaps your USDC into it first, and
                  winners are paid in it on their own. Turn it into USDC before you exit.
                </p>
              </div>
            </section>
          </div>
        </>
      )}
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

function Confirm({ deal: { kind, subject, offer }, busy, onTake }: { deal: Deal; busy: boolean; onTake: () => void }) {
  return (
    <div className="warn">
      <p>
        {kind === 'sell' ? `${subject}: sell ${shares(offer.pays)} shares` : `Swap ${usd(offer.pays)} of CASH`} for {usd(offer.gets)}, at least {usd(offer.atLeast)}.
      </p>
      <button disabled={busy} onClick={onTake}>
        {kind === 'sell' ? 'Sell' : 'Swap'}
      </button>
    </div>
  )
}
