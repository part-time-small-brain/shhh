import type { Address } from '@solana/kit'
import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { AccountMenu } from './AccountMenu.tsx'
import { ACCOUNT_NAMES, type AccountName } from './accounts.ts'
import { RegionBlocked, runningSponsor } from './chain.ts'
import { Connect, ownerRpc, type Session } from './Connect.tsx'
import { Crowd } from './Crowd.tsx'
import { DirectExit } from './DirectExit.tsx'
import { DOCS_URL } from './landing/copy.ts'
import { loadPortrait } from './landing/portrait.ts'
import { Welcome } from './landing/Welcome.tsx'
import { refreshEvery } from './plans.ts'
import { Predictions } from './Predictions.tsx'
import { PredictionsOff, PredictionsTerms } from './PredictionsTerms.tsx'
import { Seen } from './Seen.tsx'
import { useDark } from './theme.ts'
import { Trade } from './Trade.tsx'
import { depositRoom, type Pool, usePool } from './usePool.ts'
import './styles.css'

const loadFund = () => import('./Fund.tsx').then((module) => ({ default: module.Fund }))
const Fund = lazy(loadFund)
const Exit = lazy(() => import('./Exit.tsx').then((module) => ({ default: module.Exit })))
const SCREENS = ['Trade', 'Predict', 'Fund', 'Exit'] as const
type Screen = (typeof SCREENS)[number]
const PREDICTIONS_RETRY_MS = 60_000

export function App() {
  const [session, setSession] = useState<Session>()
  const [connecting, setConnecting] = useState<'open' | 'closing'>()
  const [screen, setScreen] = useState<Screen>('Trade')
  const [next, setNext] = useState<Screen>('Trade')
  const [predictionsSponsor, setPredictionsSponsor] = useState<Address>()
  const [predictionsBlocked, setPredictionsBlocked] = useState(false)
  const [refused, setRefused] = useState(false)
  const [dark, switchTheme] = useDark()
  const [funding, setFunding] = useState<Partial<Record<AccountName, boolean>>>({})
  const noteFunding = useCallback((account: AccountName, open: boolean) => setFunding((now) => ({ ...now, [account]: open })), [])

  useEffect(() => void loadPortrait().catch(() => {}), [])
  useEffect(() => {
    if (connecting) void loadFund()
  }, [connecting])
  useEffect(
    () =>
      predictionsSponsor || predictionsBlocked
        ? undefined
        : refreshEvery(
            () =>
              runningSponsor('/predictions/sponsor').catch((error: unknown) => {
                if (error instanceof RegionBlocked) setPredictionsBlocked(true)
                throw error
              }),
            PREDICTIONS_RETRY_MS,
            (sponsor) => setPredictionsSponsor(sponsor),
          ),
    [predictionsSponsor, predictionsBlocked],
  )

  function connectFor(wanted: Screen) {
    window.scrollTo(0, 0)
    setNext(wanted)
    setConnecting('open')
  }

  function open(name: Screen) {
    if (!session && (name === 'Fund' || name === 'Exit')) return connectFor(name)
    setScreen(name)
    if (connecting) setConnecting('closing')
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
              {name === 'Fund' && (funding.trading || funding.predictions) && ' (in progress)'}
            </button>
          ))}
        </nav>
        <span className="tools">
          <a href={DOCS_URL}>Docs</a>
          <button className="link" onClick={switchTheme}>
            {dark ? 'Light mode' : 'Dark mode'}
          </button>
          {session ? (
            <AccountMenu session={session} />
          ) : (
            <button className="connect" onClick={() => (connecting ? setConnecting('closing') : connectFor(screen))}>
              {connecting ? (
                'Back'
              ) : (
                <>
                  Connect<span> wallet</span>
                </>
              )}
            </button>
          )}
        </span>
      </header>

      <div className="screens" inert={connecting !== undefined}>
        <Screens
          screen={screen}
          onScreen={open}
          onConnect={() => connectFor(screen)}
          session={session}
          predictionsSponsor={predictionsSponsor}
          predictionsBlocked={predictionsBlocked}
          predictionsFunding={funding.predictions === true}
          onFunding={noteFunding}
        />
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

type ScreensProps = {
  screen: Screen
  onScreen: (screen: Screen) => void
  onConnect: () => void
  session: Session | undefined
  predictionsSponsor: Address | undefined
  predictionsBlocked: boolean
  predictionsFunding: boolean
  onFunding: (account: AccountName, open: boolean) => void
}

function Screens({ screen, onScreen, onConnect, session, predictionsSponsor, predictionsBlocked, predictionsFunding, onFunding }: ScreensProps) {
  const [picked, setPicked] = useState<AccountName>('trading')
  const [exitsOpened, setExitsOpened] = useState<readonly AccountName[]>(['trading'])
  const [allowed, setAllowed] = useState(false)
  const pool = usePool(session?.accounts.trading.signer.address)
  const showing = (on: Screen, account: AccountName) => screen === on && picked === account

  // reading the other account's balances tells the RPC the two go together, so its exit loads only once asked for
  useEffect(() => {
    if (screen === 'Exit') setExitsOpened((opened) => (opened.includes(picked) ? opened : [...opened, picked]))
  }, [screen, picked])

  const poolClosed = closedReason(pool)
  const lock = !predictionsSponsor ? (
    <p>{predictionsBlocked ? "Predictions aren't available where you are, so there is nothing to fund." : 'Predictions are off right now, so there is nothing to fund.'}</p>
  ) : allowed ? undefined : (
    <>
      <p>First confirm on the Predict screen that you may use them.</p>
      <button className="wide" onClick={() => onScreen('Predict')}>
        Go to Predict
      </button>
    </>
  )

  return (
    <>
      {(screen === 'Exit' || (screen === 'Fund' && (predictionsSponsor || predictionsFunding || picked === 'predictions'))) && (
        <fieldset className="markets accounts">
          <legend>Account</legend>
          {ACCOUNT_NAMES.map((name) => (
            <label key={name}>
              <input type="radio" name="account" checked={name === picked} onChange={() => setPicked(name)} />
              {name === 'trading' ? 'Trading account' : 'Predictions account'}
            </label>
          ))}
        </fieldset>
      )}
      <div hidden={screen !== 'Trade'}>
        <Trade pool={pool} alias={session?.accounts.trading.signer} onConnect={onConnect} onFund={() => onScreen('Fund')} />
      </div>
      <div hidden={screen !== 'Predict'}>
        {!predictionsSponsor && <PredictionsOff blocked={predictionsBlocked} />}
        {predictionsSponsor && session && !allowed && <PredictionsTerms onConfirm={() => setAllowed(true)} />}
        {predictionsSponsor && (
          <div hidden={session && !allowed}>
            <Predictions
              alias={allowed ? session?.accounts.predictions.signer : undefined}
              sponsor={predictionsSponsor}
              visible={screen === 'Predict'}
              onConnect={onConnect}
              onFund={() => {
                setPicked('predictions')
                onScreen('Fund')
              }}
            />
          </div>
        )}
      </div>
      {session &&
        ACCOUNT_NAMES.map((name) => (
          <div key={name} hidden={!showing('Fund', name)}>
            <Suspense fallback={<Loading />}>
              <Fund
                main={session.main}
                account={session.accounts[name]}
                visible={showing('Fund', name)}
                locked={name === 'predictions' ? lock : undefined}
                closed={name === 'trading' ? poolClosed : undefined}
                room={name === 'trading' ? poolRoom(pool) : undefined}
                onOpenPlan={onFunding}
              />
            </Suspense>
          </div>
        ))}
      {session &&
        exitsOpened.map((name) => (
          <div key={name} hidden={!showing('Exit', name)}>
            <Suspense fallback={<Loading />}>
              <Exit main={session.main} funder={session.funder} account={session.accounts[name]} />
            </Suspense>
            {name === 'trading' && (
              <div className="page">
                <DirectExit main={session.main} funder={session.funder} account={session.accounts.trading} pool={pool} />
              </div>
            )}
            <div className="night">
              <Seen main={session.main.address} account={session.accounts[name]} ownerRpc={ownerRpc} />
            </div>
          </div>
        ))}
    </>
  )
}

function poolRoom({ live }: Pool): bigint | undefined {
  if (!live) return undefined
  const left = depositRoom(live) - live.aliasUsdc
  return left > 0n ? left : 0n
}

function closedReason({ live, pollError, blocked }: Pool): string | undefined {
  if (!live) return blocked ? "Trading isn't available where you are, so don't send money." : pollError ? "Trading isn't open right now, so don't send money yet." : 'Checking that trading is open…'
  if (live.pool.paused) return 'The pool is paused, so it takes no deposits right now.'
  return depositRoom(live) === 0n ? 'The pool has no room for more from you right now.' : undefined
}

const Loading = () => (
  <div className="fund">
    <main />
    <Crowd others={0} payments={[]} title="…" text="Loading." />
  </div>
)
