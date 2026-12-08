import type { Address } from '@solana/kit'
import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { AccountMenu } from './AccountMenu.tsx'
import type { AccountName } from './accounts.ts'
import { runningSponsor } from './chain.ts'
import { Connect } from './Connect.tsx'
import { DOCS_URL } from './landing/copy.ts'
import { loadPortrait } from './landing/portrait.ts'
import { Welcome } from './landing/Welcome.tsx'
import { refreshEvery } from './plans.ts'
import { appScreen, isReload, navigate, type Screen, SCREENS, screenPath, usePathname } from './router.tsx'
import { Predictions } from './Predictions.tsx'
import { PredictionsOff, PredictionsTerms } from './PredictionsTerms.tsx'
import { hasKeptSession, restoreSession, type Session } from './session.ts'
import { useDark } from './theme.ts'
import type { Action } from './Portfolio.tsx'
import { Trade } from './Trade.tsx'
import { usePool } from './usePool.ts'
import './styles.css'

const loadPortfolio = () => import('./Portfolio.tsx').then((module) => ({ default: module.Portfolio }))
const Portfolio = lazy(loadPortfolio)
const PREDICTIONS_RETRY_MS = 60_000
const TERMS = 'shhh-predictions-terms'

export function App() {
  const [session, setSession] = useState<Session>()
  const [restoring, setRestoring] = useState(hasKeptSession)
  const [connecting, setConnecting] = useState<'open' | 'closing'>()
  const screen = appScreen(usePathname()) ?? 'Trade'
  const [next, setNext] = useState<Screen>('Trade')
  const [account, setAccount] = useState<AccountName>('trading')
  const [action, setAction] = useState<Action>('deposit')
  const [predictionsSponsor, setPredictionsSponsor] = useState<Address>()
  const [predictionsBlocked, setPredictionsBlocked] = useState(false)
  const [allowed, setAllowed] = useState(() => sessionStorage.getItem(TERMS) === 'yes')
  const [refused, setRefused] = useState(false)
  const [dark, switchTheme] = useDark()
  const [funding, setFunding] = useState<Partial<Record<AccountName, boolean>>>({})
  const noteFunding = useCallback((name: AccountName, open: boolean) => setFunding((now) => ({ ...now, [name]: open })), [])
  const pool = usePool(session?.accounts.trading.signer.address)

  useEffect(() => void loadPortrait().catch(() => {}), [])
  useEffect(() => {
    restoreSession()
      .then((kept) => (kept ? setSession((now) => now ?? kept) : setAllowed(false)), () => setAllowed(false))
      .finally(() => setRestoring(false))
  }, [])
  useEffect(() => {
    if (allowed) sessionStorage.setItem(TERMS, 'yes')
    else sessionStorage.removeItem(TERMS)
  }, [allowed])
  useEffect(() => {
    if (connecting || screen === 'Portfolio') void loadPortfolio()
  }, [connecting, screen])
  useEffect(
    () =>
      predictionsSponsor
        ? undefined
        : refreshEvery(
            () => runningSponsor('/predictions/sponsor'),
            PREDICTIONS_RETRY_MS,
            (sponsor) => setPredictionsSponsor(sponsor),
            () => setPredictionsBlocked(true),
          ),
    [predictionsSponsor],
  )

  function connectFor(wanted: Screen) {
    if (restoring) return
    window.scrollTo(0, 0)
    setNext(wanted)
    setConnecting('open')
  }

  function open(name: Screen) {
    if (!session && !restoring && name === 'Portfolio') return connectFor(name)
    if (name !== screen) navigate(screenPath(name))
    if (connecting) setConnecting('closing')
  }

  const portfolioFor = (name: AccountName) => () => {
    setAccount(name)
    setAction(name === 'trading' && pool.live?.aliasUsdc ? 'move' : 'deposit')
    open('Portfolio')
  }

  return (
    <div className="app">
      {!isReload() && <div className="lanes arrival" aria-hidden="true" />}
      <header>
        <span className="brand">shhh.markets</span>
        <nav aria-label="Screens">
          {Object.values(SCREENS).map((name) => (
            <button key={name} aria-current={name === (connecting === 'open' ? next : screen) ? 'page' : undefined} onClick={() => open(name)}>
              {name}
              {name === 'Portfolio' && (funding.trading || funding.predictions) && <span className="dot" role="img" aria-label="(a plan is in progress)" />}
            </button>
          ))}
        </nav>
        <span className="tools">
          <a href={DOCS_URL} target="_blank" rel="noreferrer">
            Docs
          </a>
          <button className="link" onClick={switchTheme}>
            {dark ? 'Light' : 'Dark'}
          </button>
          {session ? (
            <AccountMenu session={session} />
          ) : pool.blocked || restoring ? null : (
            <button className="connect" onClick={() => (connecting ? setConnecting('closing') : connectFor(screen))}>
              {connecting ? 'Back' : 'Connect wallet'}
            </button>
          )}
        </span>
      </header>

      <div className="screens" inert={connecting !== undefined}>
        <div hidden={screen !== 'Trade'}>
          <Trade pool={pool} alias={session?.accounts.trading.signer} onConnect={() => connectFor('Trade')} onPortfolio={portfolioFor('trading')} />
        </div>
        <div hidden={screen !== 'Predict'}>
          {!predictionsSponsor && !predictionsBlocked && <PredictionsOff />}
          {predictionsSponsor && session && !allowed && <PredictionsTerms onConfirm={() => setAllowed(true)} />}
          {(predictionsSponsor || predictionsBlocked) && (
            <div hidden={Boolean(predictionsSponsor && session && !allowed)}>
              <Predictions
                alias={allowed ? session?.accounts.predictions.signer : undefined}
                sponsor={predictionsSponsor}
                visible={screen === 'Predict'}
                onConnect={() => connectFor('Predict')}
                onPortfolio={portfolioFor('predictions')}
              />
            </div>
          )}
        </div>
        {!session && !restoring && screen === 'Portfolio' && (
          <div className="portfolio">
            <section className="panel">
              <div className="panel-body">
                <p>Connect your wallet to see your portfolio.</p>
                <button className="wide hot" onClick={() => connectFor('Portfolio')}>
                  Connect wallet
                </button>
              </div>
            </section>
          </div>
        )}
        {session && (
          <div hidden={screen !== 'Portfolio'}>
            <Suspense fallback={<p className="hint">Loading…</p>}>
              <Portfolio
                session={session}
                pool={pool}
                visible={screen === 'Portfolio'}
                account={account}
                onAccount={setAccount}
                action={action}
                onAction={setAction}
                predictions={{ sponsor: predictionsSponsor, blocked: predictionsBlocked, allowed, onAllow: () => setAllowed(true) }}
                onFunding={noteFunding}
              />
            </Suspense>
          </div>
        )}
      </div>
      {connecting && (
        <Welcome dark={dark} startsInside goesInside={connecting === 'closing'} onInside={() => setConnecting(undefined)}>
          <Connect
            closing={connecting === 'closing'}
            refused={refused}
            onRefuse={() => setRefused(true)}
            onConnected={(connected) => {
              setSession(connected)
              if (next !== screen) navigate(screenPath(next))
              setConnecting('closing')
            }}
          />
        </Welcome>
      )}
    </div>
  )
}
