import type { Address } from '@solana/kit'
import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { AccountMenu } from './AccountMenu.tsx'
import type { AccountName } from './accounts.ts'
import { runningSponsor } from './chain.ts'
import { Connect, type Session } from './Connect.tsx'
import { DOCS_URL } from './landing/copy.ts'
import { loadPortrait } from './landing/portrait.ts'
import { Welcome } from './landing/Welcome.tsx'
import { refreshEvery } from './plans.ts'
import { Predictions } from './Predictions.tsx'
import { PredictionsOff, PredictionsTerms } from './PredictionsTerms.tsx'
import { useDark } from './theme.ts'
import type { Action } from './Portfolio.tsx'
import { Trade } from './Trade.tsx'
import { usePool } from './usePool.ts'
import './styles.css'

const loadPortfolio = () => import('./Portfolio.tsx').then((module) => ({ default: module.Portfolio }))
const Portfolio = lazy(loadPortfolio)
const SCREENS = ['Trade', 'Predict', 'Portfolio'] as const
type Screen = (typeof SCREENS)[number]
const PREDICTIONS_RETRY_MS = 60_000

export function App() {
  const [session, setSession] = useState<Session>()
  const [connecting, setConnecting] = useState<'open' | 'closing'>()
  const [screen, setScreen] = useState<Screen>('Trade')
  const [next, setNext] = useState<Screen>('Trade')
  const [account, setAccount] = useState<AccountName>('trading')
  const [action, setAction] = useState<Action>('deposit')
  const [predictionsSponsor, setPredictionsSponsor] = useState<Address>()
  const [predictionsBlocked, setPredictionsBlocked] = useState(false)
  const [allowed, setAllowed] = useState(false)
  const [refused, setRefused] = useState(false)
  const [dark, switchTheme] = useDark()
  const [funding, setFunding] = useState<Partial<Record<AccountName, boolean>>>({})
  const noteFunding = useCallback((name: AccountName, open: boolean) => setFunding((now) => ({ ...now, [name]: open })), [])
  const pool = usePool(session?.accounts.trading.signer.address)

  useEffect(() => void loadPortrait().catch(() => {}), [])
  useEffect(() => {
    if (connecting) void loadPortfolio()
  }, [connecting])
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
    window.scrollTo(0, 0)
    setNext(wanted)
    setConnecting('open')
  }

  function open(name: Screen) {
    if (!session && name === 'Portfolio') return connectFor(name)
    window.scrollTo(0, 0)
    setScreen(name)
    if (connecting) setConnecting('closing')
  }

  const portfolioFor = (name: AccountName) => () => {
    setAccount(name)
    setAction(name === 'trading' && pool.live?.aliasUsdc ? 'move' : 'deposit')
    open('Portfolio')
  }

  return (
    <div className="app">
      <div className="lanes arrival" aria-hidden="true" />
      <header>
        <span className="brand">shhh.markets</span>
        <nav aria-label="Screens">
          {SCREENS.map((name) => (
            <button key={name} aria-current={name === (connecting === 'open' ? next : screen) ? 'page' : undefined} onClick={() => open(name)}>
              {name}
              {name === 'Portfolio' && (funding.trading || funding.predictions) && <span className="dot" role="img" aria-label="(a plan is in progress)" />}
            </button>
          ))}
        </nav>
        <span className="tools">
          <a href={DOCS_URL}>Docs</a>
          <button className="link" onClick={switchTheme}>
            {dark ? 'Light' : 'Dark'}
          </button>
          {session ? (
            <AccountMenu session={session} />
          ) : pool.blocked ? null : (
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
              setScreen(next)
              setConnecting('closing')
            }}
          />
        </Welcome>
      )}
    </div>
  )
}
