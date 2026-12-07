import { type AliasSigner, deriveAliases } from '@shhh/core'
import { type Address, createSolanaRpc } from '@solana/kit'
import type { Wallet } from '@wallet-standard/base'
import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { type Account, ACCOUNT_NAMES, type AccountName } from './accounts.ts'
import { lookupTables, runningSponsor } from './chain.ts'
import { ORIGIN, OWNER_RPC_URL } from './config.ts'
import { Crowd } from './Crowd.tsx'
import { DirectExit } from './DirectExit.tsx'
import { errorText, short } from './format.ts'
import { DOCS_URL } from './landing/copy.ts'
import { Welcome } from './landing/Welcome.tsx'
import { checkConnect } from './owner.ts'
import { refreshEvery } from './plans.ts'
import { Predictions } from './Predictions.tsx'
import { PredictionsTerms } from './PredictionsTerms.tsx'
import { Seen } from './Seen.tsx'
import { StepTitle } from './StepTitle.tsx'
import { useDark } from './theme.ts'
import { Trade } from './Trade.tsx'
import { usePool } from './usePool.ts'
import { connect, type MainWallet, watchWallets } from './wallet.ts'
import './styles.css'

const loadFund = () => import('./Fund.tsx').then((module) => ({ default: module.Fund }))
const Fund = lazy(loadFund)
const Exit = lazy(() => import('./Exit.tsx').then((module) => ({ default: module.Exit })))
const ownerRpc = createSolanaRpc(OWNER_RPC_URL)
const SCREENS = ['Fund', 'Trade', 'Predictions', 'Exit'] as const
type Screen = (typeof SCREENS)[number]
const PREDICTIONS_RETRY_MS = 60_000
type Accounts = Record<AccountName, Account>

export function App() {
  const [wallets, setWallets] = useState<Wallet[]>([])
  const [attested, setAttested] = useState<boolean>()
  const [main, setMain] = useState<MainWallet>()
  const [funder, setFunder] = useState<Address>()
  const [accounts, setAccounts] = useState<Accounts>()
  const [predictionsSponsor, setPredictionsSponsor] = useState<Address>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [screen, setScreen] = useState<Screen>('Fund')
  const [dark, switchTheme] = useDark()
  const [inside, setInside] = useState(false)
  const enter = useCallback(() => setInside(true), [])
  const [funding, setFunding] = useState<Partial<Record<AccountName, boolean>>>({})
  const noteFunding = useCallback((account: AccountName, open: boolean) => setFunding((now) => ({ ...now, [account]: open })), [])
  const alias = accounts?.[screen === 'Predictions' ? 'predictions' : 'trading'].signer

  useEffect(() => watchWallets(setWallets), [])
  useEffect(() => {
    if (main) void loadFund()
  }, [main])
  useEffect(
    () => (accounts && !predictionsSponsor ? refreshEvery(() => runningSponsor('/predictions/sponsor'), PREDICTIONS_RETRY_MS, (sponsor) => setPredictionsSponsor(sponsor)) : undefined),
    [accounts, predictionsSponsor],
  )

  async function run(step: () => Promise<void>) {
    setError(undefined)
    setBusy(true)
    try {
      await step()
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="app">
      <header>
        <span className="brand">shhh.markets</span>
        {accounts && (
          <nav aria-label="Screens">
            {SCREENS.filter((name) => name !== 'Predictions' || predictionsSponsor).map((name) => (
              <button key={name} aria-current={name === screen ? 'page' : undefined} onClick={() => setScreen(name)}>
                {name}
                {name === 'Fund' && (funding.trading || funding.predictions) && ' (in progress)'}
              </button>
            ))}
          </nav>
        )}
        <span className="tools">
          {main && (
            <span className="ids">
              wallet {short(main.address)}
              {alias && `, private account ${short(alias.address)}`}
            </span>
          )}
          <a href={DOCS_URL}>Docs</a>
          <button className="link" onClick={switchTheme}>
            {dark ? 'Light mode' : 'Dark mode'}
          </button>
        </span>
      </header>

      {main && accounts && (
        <Screens
          screen={screen}
          onScreen={setScreen}
          main={main}
          funder={funder}
          accounts={accounts}
          predictionsSponsor={predictionsSponsor}
          predictionsFunding={funding.predictions === true}
          onFunding={noteFunding}
        />
      )}
      {!inside && (
        <Welcome dark={dark} onEntered={accounts && enter}>
          {attested === undefined && (
            <>
              <h1>Before you connect.</h1>
              <p>
                I am not a resident or citizen of, or located in, the United States, Canada, the United Kingdom, Cuba, Iran, North Korea, Syria, Russia, Belarus, Crimea, Donetsk,
                Luhansk or the occupied parts of Kherson and Zaporizhzhia, and I am not using a VPN or anything else to hide where I am.
              </p>
              <div className="actions">
                <button onClick={() => setAttested(true)}>I confirm</button>
                <button className="secondary" onClick={() => setAttested(false)}>
                  I can't confirm
                </button>
              </div>
              <p className="small">
                From a blocked region our servers refuse every request, withdrawals included. Your funds stay in the pool, which never pauses withdrawals: withdraw from an allowed
                region. shhh offers no other way.
              </p>
            </>
          )}
          {attested === false && <StepTitle>shhh is not available to you.</StepTitle>}

          {attested && !main && (
            <>
              <StepTitle>Connect your wallet.</StepTitle>
              <p>It pays into a privacy service and signs a few messages. It never appears in a trade, and our servers never see it.</p>
              {wallets.length === 0 && <p>No Solana wallet found in this browser.</p>}
              <div className="actions">
                {wallets.map((wallet) => (
                  <button
                    key={wallet.name}
                    disabled={busy}
                    onClick={() =>
                      run(async () => {
                        const connected = await connect(wallet)
                        setFunder(await checkConnect(ownerRpc, connected))
                        setMain(connected)
                      })
                    }
                  >
                    {wallet.name}
                  </button>
                ))}
              </div>
              <details>
                <summary>What gets checked and signed</summary>
                <ul>
                  <li>
                    First, this browser checks your wallet, every account it shares and the wallet that funded it (the fee payer of its oldest transaction; a wallet with 10,000 or
                    more transactions is refused) against the few Solana addresses OFAC lists (exact match, no exposure analysis).
                  </li>
                  <li>Privacy Cash's relayer screens deposits on its side, Cloak's relay each withdrawal.</li>
                  <li>
                    Your wallet only signs the message that creates your private accounts, the key message of each privacy rail plan, and its own deposits into the rail (funding,
                    and SOL for an exit), and with Cloak the plan's key registration and each withdrawal request.
                  </li>
                </ul>
              </details>
            </>
          )}

          {main && !accounts && (
            <>
              <StepTitle>Create your private accounts.</StepTitle>
              <p>
                Your wallet signs a message for <code>{new URL(ORIGIN).host}</code> twice. The signature becomes the keys of two accounts that live only in this tab, one for
                trading and one for predictions.
              </p>
              <div className="actions">
                <button
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      setAccounts(accountsOf(await deriveAliases(main, ORIGIN, 0, lookupTables)))
                    })
                  }
                >
                  Sign and create
                </button>
              </div>
              <p className="small">Anyone who gets that signature controls both accounts: only sign it on this site.</p>
            </>
          )}
          {error && <p className="error">{error}</p>}
        </Welcome>
      )}
    </div>
  )
}

function accountsOf({ perps, predictions }: { perps: AliasSigner; predictions: AliasSigner }): Accounts {
  return {
    trading: { name: 'trading', signer: perps, other: predictions.address },
    predictions: { name: 'predictions', signer: predictions, other: perps.address },
  }
}

type ScreensProps = {
  screen: Screen
  onScreen: (screen: Screen) => void
  main: MainWallet
  funder: Address | undefined
  accounts: Accounts
  predictionsSponsor: Address | undefined
  predictionsFunding: boolean
  onFunding: (account: AccountName, open: boolean) => void
}

function Screens({ screen, onScreen, main, funder, accounts, predictionsSponsor, predictionsFunding, onFunding }: ScreensProps) {
  const [picked, setPicked] = useState<AccountName>('trading')
  const [exitsOpened, setExitsOpened] = useState<readonly AccountName[]>(['trading'])
  const [allowed, setAllowed] = useState(false)
  const pool = usePool(accounts.trading.signer.address)
  const showing = (on: Screen, account: AccountName) => screen === on && picked === account

  // reading the other account's balances tells the RPC the two go together, so its exit loads only once asked for
  useEffect(() => {
    if (screen === 'Exit') setExitsOpened((opened) => (opened.includes(picked) ? opened : [...opened, picked]))
  }, [screen, picked])

  const lock = !predictionsSponsor ? (
    <p>Predictions are off right now, so there is nothing to fund.</p>
  ) : allowed ? undefined : (
    <>
      <p>First confirm on the Predictions screen that you may use them.</p>
      <button className="wide" onClick={() => onScreen('Predictions')}>
        Go to Predictions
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
      {ACCOUNT_NAMES.map((name) => (
        <div key={name} hidden={!showing('Fund', name)}>
          <Suspense fallback={<Loading />}>
            <Fund main={main} account={accounts[name]} visible={showing('Fund', name)} locked={name === 'predictions' ? lock : undefined} onOpenPlan={onFunding} />
          </Suspense>
        </div>
      ))}
      <div hidden={screen !== 'Trade'}>
        <Trade pool={pool} alias={accounts.trading.signer} />
      </div>
      {predictionsSponsor && (
        <div hidden={screen !== 'Predictions'}>
          {!allowed && <PredictionsTerms onConfirm={() => setAllowed(true)} />}
          {allowed && (
            <Predictions
              alias={accounts.predictions.signer}
              sponsor={predictionsSponsor}
              visible={screen === 'Predictions'}
              onFund={() => {
                setPicked('predictions')
                onScreen('Fund')
              }}
            />
          )}
        </div>
      )}
      {exitsOpened.map((name) => (
        <div key={name} hidden={!showing('Exit', name)}>
          <Suspense fallback={<Loading />}>
            <Exit main={main} funder={funder} account={accounts[name]} />
          </Suspense>
          {name === 'trading' && (
            <div className="page">
              <DirectExit main={main} funder={funder} account={accounts.trading} pool={pool} />
            </div>
          )}
          <div className="night">
            <Seen main={main.address} account={accounts[name]} ownerRpc={ownerRpc} />
          </div>
        </div>
      ))}
    </>
  )
}

const Loading = () => (
  <div className="fund">
    <main />
    <Crowd others={0} payments={[]} title="…" text="Loading." />
  </div>
)
