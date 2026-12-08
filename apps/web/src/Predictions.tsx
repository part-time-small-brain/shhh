import { CASH_MINT, SWAP_FEE } from '@shhh/sdk'
import type { Address, TransactionPartialSigner } from '@solana/kit'
import { useEffect, useState } from 'react'
import { AmountInput, amountProblem } from './AmountInput.tsx'
import { errorText, parseAmount, usd } from './format.ts'
import { Odds } from './Odds.tsx'
import { refreshEvery } from './plans.ts'
import {
  accept,
  type Bet,
  type Category,
  cents,
  chance,
  holdings,
  localTime,
  type Offer,
  openBets,
  openEvents,
  percent,
  placeBet,
  quoteTrade,
  rulesText,
  setUpPredictions,
  swapFor,
  type Side,
  type WorldMarket,
} from './world.ts'
import './predict.css'

const EVENTS_REFRESH_MS = 60_000
const ACCOUNT_REFRESH_MS = 20_000
// the sponsor co-signs for 90 s, but the quote's blockhash can run out sooner
const OFFER_MS = 40_000
const CARD_MARKETS = 3
const QUICK_DOLLARS = [1n, 10n, 50n]
const CATEGORIES = { crypto: 'Crypto', sports: 'Sports' }
const SIDES = { yes: 'Yes', no: 'No' }
const DONE = { buy: 'Bet placed', sell: 'Sold' }

type Listing = Awaited<ReturnType<typeof openEvents>>[number]
type Deal = { kind: 'buy' | 'sell'; subject: string; offer: Offer; mint?: Address }
type Props = { alias: TransactionPartialSigner | undefined; sponsor: Address | undefined; visible: boolean; onConnect: () => void; onPortfolio: () => void }

const shares = (atoms: bigint) => (Number(atoms / 10_000n) / 100).toLocaleString('en-US')
const atomsOf = (value: string) => BigInt(/^\d+/.exec(value)?.[0] ?? '0')
// World volumes have 6 decimals
const volume = (atoms: number) => `${(atoms / 1e6).toLocaleString('en-US', { style: 'currency', currency: 'USD', notation: 'compact' })} vol`
const askOf = (market: WorldMarket, side: Side) => (side === 'yes' ? market.yesAsk : market.noAsk)

export function Predictions({ alias, sponsor, visible, onConnect, onPortfolio }: Props) {
  const [category, setCategory] = useState<Category>('crypto')
  const [search, setSearch] = useState('')
  const [events, setEvents] = useState<Listing[]>()
  const [money, setMoney] = useState<Awaited<ReturnType<typeof holdings>>>()
  const [bets, setBets] = useState<Bet[]>()
  const [picked, setPicked] = useState<{ listing: Listing; ticker: string }>()
  const [side, setSide] = useState<Side>('yes')
  const [stake, setStake] = useState('')
  const [deal, setDeal] = useState<Deal>()
  const [status, setStatus] = useState<{ kind: Deal['kind']; text: string }>()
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

  async function step(kind: Deal['kind'], label: string, work: () => Promise<void>) {
    setBusy(true)
    setStatus({ kind, text: `${label}…` })
    try {
      await work()
    } catch (error) {
      setStatus({ kind, text: `${label} failed: ${errorText(error)}` })
    } finally {
      setBusy(false)
    }
  }

  const quote = (kind: Deal['kind'], subject: string, read: (alias: Address, sponsor: Address) => Promise<Offer>, mint?: Address) =>
    step(kind, 'Asking for a price', async () => {
      if (!alias || !sponsor) return
      setDeal(undefined)
      if (!(await holdings(alias.address)).isSetUp) await setUpPredictions(alias, sponsor)
      setDeal({ kind, subject, offer: await read(alias.address, sponsor), ...(mint && { mint }) })
      setStatus(undefined)
    })

  const take = ({ kind, subject, offer, mint }: Deal) =>
    step(kind, 'Sending', async () => {
      setDeal(undefined)
      if (!alias || !sponsor) return
      const moved = mint ? await placeBet(alias, sponsor, mint, offer) : await accept(offer, alias)
      if (moved && mint) {
        setDeal({ kind, subject, offer: moved, mint })
        return setStatus({ kind, text: 'The price moved, so nothing was bet. Here is the new one.' })
      }
      setStatus({ kind, text: `${DONE[kind]}: ${subject}.` })
    })

  function open(listing: Listing, ticker: string, chosen: Side = 'yes') {
    window.scrollTo(0, 0)
    setPicked({ listing, ticker })
    setSide(chosen)
    setDeal(undefined)
  }

  const fresh = events ? events.find(({ event }) => event.ticker === picked?.listing.event.ticker) : picked?.listing
  const listed = fresh?.markets.find(({ ticker }) => ticker === picked?.ticker)
  const listing = fresh ?? picked?.listing
  const market = listed ?? picked?.listing.markets.find(({ ticker }) => ticker === picked.ticker)
  const spend = parseAmount(stake, 6)
  const ask = market && askOf(market, side)
  const estimate = spend && ask ? BigInt(Math.floor(Number(spend) / Number(ask))) : undefined
  const buying = deal?.kind === 'buy' ? deal : undefined
  const short = money && spend && money.cash < spend && money.usdc < swapFor(spend - money.cash)
  const query = search.trim().toLowerCase()
  const found = events?.filter(({ event }) => event.title.toLowerCase().includes(query))

  return (
    <div className="predict">
      {!listing || !market ? (
        <>
          <header className="head">
            <h1>Predictions</h1>
            <input type="search" aria-label="Search markets" placeholder="Search markets" value={search} onChange={({ target }) => setSearch(target.value)} />
          </header>
          <div className="tabs" role="tablist" aria-label="Category">
            {(['crypto', 'sports'] as const).map((option) => (
              <button key={option} role="tab" aria-selected={option === category} onClick={() => setCategory(option)}>
                {CATEGORIES[option]}
              </button>
            ))}
          </div>
          {!found && (
            <div className="grid" aria-busy="true">
              <p className="hint">Loading open questions…</p>
              {Array.from({ length: 8 }, (_, i) => (
                <div key={i} className="panel card skeleton" />
              ))}
            </div>
          )}
          {events?.length === 0 && <p className="hint">Nothing open here right now.</p>}
          {events && events.length > 0 && found?.length === 0 && <p className="hint">No market matches that.</p>}
          {found && found.length > 0 && (
            <div className="grid">
              {found.map((each) => (
                <Card key={each.event.ticker} listing={each} onOpen={(ticker, chosen) => open(each, ticker, chosen)} />
              ))}
            </div>
          )}
        </>
      ) : (
        <>
          <button className="link back" disabled={busy} onClick={() => setPicked(undefined)}>
            All markets
          </button>
          <header className="title">
            <h1>{listing.event.title}</h1>
            <p className="hint">{[listing.event.subtitle, volume(listing.event.volume), `Closes ${localTime(market.closeTime)}`].filter(Boolean).join(' · ')}</p>
          </header>
          <div className="event">
            <div className="main">
              <Odds key={market.ticker} market={market} label={market.title} visible={visible} />
              <section className="panel">
                <div className="panel-head">
                  <h2>Outcomes</h2>
                </div>
                <ul className="outcomes">
                  {listing.markets.map((each) => (
                    <Outcome
                      key={each.ticker}
                      text={each.title}
                      market={each}
                      chosen={each.ticker === market.ticker ? side : undefined}
                      disabled={busy}
                      onPick={(chosen) => open(listing, each.ticker, chosen)}
                    />
                  ))}
                </ul>
              </section>
            </div>
            <aside className="panel ticket">
              <div className="panel-head">
                <h2>{market.title}</h2>
              </div>
              <div className="tabs" role="tablist" aria-label="Order">
                <button role="tab" aria-selected="true">
                  Buy
                </button>
              </div>
              <div className="panel-body">
                {market.yesSubTitle && market.yesSubTitle !== SIDES.yes && <p className="hint">Yes means: {market.yesSubTitle}.</p>}
                <div className="seg" role="group" aria-label="Outcome">
                  {(['yes', 'no'] as const).map((option) => (
                    <button
                      key={option}
                      className={option === 'yes' ? 'long' : 'short'}
                      aria-pressed={option === side}
                      disabled={busy}
                      onClick={() => {
                        setSide(option)
                        setDeal(undefined)
                      }}
                    >
                      {SIDES[option]} {cents(askOf(market, option)) ?? '–'}
                    </button>
                  ))}
                </div>
                <label className="box">
                  <span>Amount</span>
                  <AmountInput
                    id="stake"
                    label="Dollars to bet"
                    value={stake}
                    disabled={busy}
                    onChange={(value) => {
                      setStake(value)
                      setDeal(undefined)
                    }}
                  />
                </label>
                <div className="quick">
                  {QUICK_DOLLARS.map((dollars) => (
                    <button
                      key={dollars}
                      className="secondary small"
                      disabled={busy}
                      onClick={() => {
                        setStake(String(Number((spend ?? 0n) + dollars * 1_000_000n) / 1e6))
                        setDeal(undefined)
                      }}
                    >
                      +${dollars.toString()}
                    </button>
                  ))}
                </div>
                <dl className="kv">
                  {alias && (
                    <div>
                      <dt>Balance</dt>
                      <dd>{money ? usd(money.usdc + money.cash) : '–'}</dd>
                    </div>
                  )}
                  {buying ? (
                    <>
                      <div>
                        <dt>You pay</dt>
                        <dd>{usd(buying.offer.pays)}</dd>
                      </div>
                      <div>
                        <dt>Shares</dt>
                        <dd>{shares(buying.offer.gets)}</dd>
                      </div>
                      <div>
                        <dt>At least</dt>
                        <dd>{shares(buying.offer.atLeast)}</dd>
                      </div>
                      {money && money.cash < buying.offer.pays && (
                        <div>
                          <dt>USDC swapped to CASH first</dt>
                          <dd>via Jupiter (Manifest), up to 0.5% slippage, {usd(SWAP_FEE)} fee</dd>
                        </div>
                      )}
                      <div className="total">
                        <dt>Payout if right</dt>
                        <dd>{usd(buying.offer.gets)}</dd>
                      </div>
                    </>
                  ) : (
                    <>
                      <div>
                        <dt>Avg price</dt>
                        <dd>{cents(ask) ?? '–'}</dd>
                      </div>
                      <div>
                        <dt>Shares</dt>
                        <dd>{estimate ? `~${shares(estimate)}` : '–'}</dd>
                      </div>
                      <div className="total">
                        <dt>Potential payout</dt>
                        <dd>{estimate ? `~${usd(estimate)}` : '–'}</dd>
                      </div>
                    </>
                  )}
                  <div>
                    <dt>Our fee</dt>
                    <dd>{buying ? usd(buying.offer.fee) : 'Up to 2%, less the likelier the outcome, at least $0.01'}</dd>
                  </div>
                  <div>
                    <dt>Network fees</dt>
                    <dd>Paid by our sponsor, out of our fee</dd>
                  </div>
                </dl>
                <p className="hint">
                  {buying
                    ? "Each share pays $1 if you're right and nothing if you're not. A cancelled question can pay both sides a part."
                    : (listed ? stake && amountProblem(stake) : "World isn't listing this question right now.") ||
                      (short
                        ? `Your predictions account has ${usd(money.usdc + money.cash)}, and swapping USDC to CASH costs ${usd(SWAP_FEE)} (at least $0.02 a swap).`
                        : `You'll see the exact price before you bet.${money?.isSetUp === false ? ' The first bet also sets up your account, on us.' : ''}`)}
                </p>
                {!sponsor ? (
                  <button className="wide" disabled>
                    Not available where you are
                  </button>
                ) : !alias ? (
                  <button className="wide hot" onClick={onConnect}>
                    Connect wallet
                  </button>
                ) : buying ? (
                  <button className={`wide ${side === 'yes' ? 'long' : 'short'}`} disabled={busy} onClick={() => void take(buying)}>
                    Buy {buying.subject} for {usd(buying.offer.pays)}
                  </button>
                ) : short ? (
                  <button className="wide" onClick={onPortfolio}>
                    Add money
                  </button>
                ) : (
                  <button
                    className="wide hot"
                    disabled={busy || !money || !spend || !listed || !ask}
                    onClick={() => {
                      const { yesMint, noMint } = market.accounts[CASH_MINT]!
                      const mint = side === 'yes' ? yesMint : noMint
                      void quote('buy', SIDES[side], (address, payer) => quoteTrade(address, payer, CASH_MINT, mint, spend!), mint)
                    }}
                  >
                    See the price
                  </button>
                )}
                {status?.kind === 'buy' && (
                  <p className="status" aria-live="polite">
                    {status.text}
                  </p>
                )}
              </div>
            </aside>
              <section className="panel rules">
                <div className="panel-head">
                  <h2>How it settles</h2>
                </div>
                <div className="panel-body">
                  <p>{rulesText(market)}</p>
                  {listing.event.settlementSources?.length ? (
                    <p className="hint">
                      Sources:{' '}
                      {listing.event.settlementSources.map(({ name, url }, i) => (
                        <span key={i}>
                          {i > 0 && ', '}
                          <a href={url} target="_blank" rel="noreferrer">
                            {name}
                          </a>
                        </span>
                      ))}
                    </p>
                  ) : null}
                </div>
              </section>
          </div>
        </>
      )}

      <section className="panel bets">
        <div className="tabs" role="tablist" aria-label="Your bets">
          <button role="tab" aria-selected="true">
            Open bets{bets && alias ? ` (${bets.length})` : ''}
          </button>
        </div>
        <div className="panel-body">
          {!alias && <p className="hint">{sponsor ? 'Connect a wallet to see your bets.' : "Betting isn't available where you are."}</p>}
          {alias && !bets && <p className="hint">Loading…</p>}
          {alias && bets?.length === 0 && <p className="hint">Nothing open.</p>}
          {alias && <p className="hint">Bets are public. Our server and RPC provider can tell your two private accounts go together.</p>}
          {alias && bets && bets.length > 0 && (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Market</th>
                    <th>Side</th>
                    <th>Shares</th>
                    <th>Paid</th>
                    <th>Worth now</th>
                    <th>P/L</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {bets.map((bet) => {
                    const worth = bet.marketValueUsd ? atomsOf(bet.marketValueUsd) : undefined
                    const gain = worth === undefined ? undefined : worth - atomsOf(bet.costBasisUsd)
                    return (
                      <tr key={bet.outcomeMint}>
                        <td className="wrap">{bet.marketTitle}</td>
                        <td className={bet.outcome === 'yes' ? 'green' : 'red'}>{bet.outcome === 'yes' ? 'Yes' : 'No'}</td>
                        <td>{shares(atomsOf(bet.size))}</td>
                        <td>{usd(atomsOf(bet.costBasisUsd))}</td>
                        <td>{worth === undefined ? '–' : usd(worth)}</td>
                        <td className={gain === undefined ? '' : gain >= 0n ? 'green' : 'red'}>{gain === undefined ? '–' : usd(gain)}</td>
                        <td className="end">
                          {bet.status === 'active' ? (
                            <button
                              className="secondary small"
                              disabled={busy}
                              onClick={() =>
                                void quote('sell', `${bet.outcome === 'yes' ? 'Yes' : 'No'} on ${bet.marketTitle}`, (address, payer) =>
                                  quoteTrade(address, payer, bet.outcomeMint, CASH_MINT, atomsOf(bet.size)),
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
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
          {status?.kind === 'sell' && <p className="status">{status.text}</p>}
          {deal?.kind === 'sell' && (
            <div className="warn">
              <p>
                {deal.subject}: sell {shares(deal.offer.pays)} shares for {usd(deal.offer.gets)}, at least {usd(deal.offer.atLeast)}
                {deal.offer.fee > 0n && `, after our ${usd(deal.offer.fee)} fee`}.
              </p>
              <button disabled={busy} onClick={() => void take(deal)}>
                Sell
              </button>
            </div>
          )}
        </div>
      </section>
    </div>
  )
}

function Card({ listing: { event, markets }, onOpen }: { listing: Listing; onOpen: (ticker: string, side?: Side) => void }) {
  const first = markets[0]!
  return (
    <article className="panel card" onClick={() => onOpen(first.ticker)}>
      <h3>
        <button className="link">{event.title}</button>
      </h3>
      <p className="hint">{event.subtitle}</p>
      <ul className="outcomes">
        {markets.slice(0, CARD_MARKETS).map((market) => (
          <Outcome
            key={market.ticker}
            text={markets.length === 1 ? `Closes ${localTime(market.closeTime)}` : market.title}
            alone={markets.length === 1}
            market={market}
            onPick={(side) => onOpen(market.ticker, side)}
          />
        ))}
      </ul>
      <footer className="hint">
        <span>{volume(event.volume)}</span>
        {markets.length > CARD_MARKETS && <span>+{markets.length - CARD_MARKETS} more</span>}
      </footer>
    </article>
  )
}

type OutcomeProps = { text: string; market: WorldMarket; alone?: boolean; chosen?: Side | undefined; disabled?: boolean; onPick: (side: Side) => void }

function Outcome({ text, market, alone, chosen, disabled, onPick }: OutcomeProps) {
  return (
    <li className={alone ? 'alone' : undefined}>
      <span>{text}</span>
      <strong>{percent(chance(market)!)}</strong>
      {(['yes', 'no'] as const).map((side) => {
        const price = cents(askOf(market, side))
        return (
          <button
            key={side}
            className={`small ${side}`}
            aria-pressed={chosen && side === chosen}
            disabled={disabled || !price}
            onClick={(click) => {
              click.stopPropagation()
              onPick(side)
            }}
          >
            {SIDES[side]} {price ?? '–'}
          </button>
        )
      })}
    </li>
  )
}
