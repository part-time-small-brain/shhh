import { type AliasSigner, deriveAliases } from '@shhh/core'
import { type Address, createSolanaRpc } from '@solana/kit'
import type { Wallet } from '@wallet-standard/base'
import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { type Account, ACCOUNT_NAMES, type AccountName } from './accounts.ts'
import { lookupTables, runningSponsor } from './chain.ts'
import { ORIGIN, OWNER_RPC_URL } from './config.ts'
import { DirectExit } from './DirectExit.tsx'
import { errorText, short } from './format.ts'
import { checkConnect } from './owner.ts'
import { Predictions } from './Predictions.tsx'
import { Seen } from './Seen.tsx'
import { useDark } from './theme.ts'
import { Trade } from './Trade.tsx'
import { usePool } from './usePool.ts'
import { connect, type MainWallet, watchWallets } from './wallet.ts'
import './styles.css'

const Fund = lazy(() => import('./Fund.tsx').then((module) => ({ default: module.Fund })))
const Exit = lazy(() => import('./Exit.tsx').then((module) => ({ default: module.Exit })))
const ownerRpc = createSolanaRpc(OWNER_RPC_URL)
const SCREENS = ['Fund', 'Trade', 'Predictions', 'Exit'] as const
type Screen = (typeof SCREENS)[number]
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
  const [funding, setFunding] = useState<Partial<Record<AccountName, boolean>>>({})
  const noteFunding = useCallback((account: AccountName, open: boolean) => setFunding((now) => ({ ...now, [account]: open })), [])
  const alias = accounts?.[screen === 'Predictions' ? 'predictions' : 'trading'].signer

  useEffect(() => watchWallets(setWallets), [])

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
          <button className="link" onClick={switchTheme}>
            {dark ? 'Light mode' : 'Dark mode'}
          </button>
        </span>
      </header>

      {attested === undefined && (
        <section className="start">
          <h1>Before you connect.</h1>
          <p>
            I am not a resident or citizen of, or located in, the United States, Canada, the United Kingdom, Cuba, Iran, North
            Korea, Syria, Russia, Belarus, Crimea, Donetsk, Luhansk or the occupied parts of Kherson and Zaporizhzhia, and I am not
            using a VPN or anything else to hide where I am.
          </p>
          <p>
            From a blocked region our servers refuse every request, withdrawals included. Your funds stay in the pool, which
            never pauses withdrawals: withdraw from an allowed region. shhh offers no other way.
          </p>
          <button onClick={() => setAttested(true)}>I confirm</button>
          <button className="secondary" onClick={() => setAttested(false)}>
            I can't confirm
          </button>
        </section>
      )}
      {attested === false && (
        <section className="start">
          <p className="error">shhh is not available to you.</p>
        </section>
      )}

      {attested && !main && (
        <section className="start">
          <h1>Connect your wallet.</h1>
          <ul className="facts">
            <li>
              First, this browser checks your wallet, every account it shares and the wallet that funded it (the fee payer of its
              oldest transaction; a wallet with 10,000 or more transactions is refused) against the few Solana addresses OFAC lists (exact match, no exposure analysis). None of
              our servers sees your wallet.
            </li>
            <li>Privacy Cash's relayer screens deposits on its side, Cloak's relay each withdrawal.</li>
            <li>
              Your wallet only signs the message that creates your private account, the key message of each privacy rail plan,
              and its own deposits into the rail (funding, and SOL for an exit), and with Cloak the plan's key registration and
              each withdrawal request. It never appears in a trade.
            </li>
          </ul>
          {wallets.length === 0 && <p>No Solana wallet found in this browser.</p>}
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
        </section>
      )}

      {main && !accounts && (
        <section className="start">
          <h1>Create your private account.</h1>
          <p>
            Your wallet signs a message for <code>{new URL(ORIGIN).host}</code> twice. The signature becomes the keys of two
            new accounts that live only in this tab, one for trading and one for predictions.
          </p>
          <p className="warn">Anyone who gets that signature controls the account: only sign it on this site.</p>
          <button disabled={busy} onClick={() =>
              run(async () => {
                setAccounts(accountsOf(await deriveAliases(main, ORIGIN, 0, lookupTables)))
                void runningSponsor('/predictions/sponsor').then(setPredictionsSponsor, () => {})
              })
            }>
            Sign and create
          </button>
        </section>
      )}

      {main && accounts && <Screens screen={screen} onScreen={setScreen} main={main} funder={funder} accounts={accounts} predictionsSponsor={predictionsSponsor} onFunding={noteFunding} />}
      {error && (
        <section className="start">
          <p className="error">{error}</p>
        </section>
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
  onFunding: (account: AccountName, open: boolean) => void
}

function Screens({ screen, onScreen, main, funder, accounts, predictionsSponsor, onFunding }: ScreensProps) {
  const [picked, setPicked] = useState<AccountName>('trading')
  const [exitsOpened, setExitsOpened] = useState<readonly AccountName[]>(['trading'])
  const pool = usePool(accounts.trading.signer.address)
  const showing = (on: Screen, account: AccountName) => screen === on && picked === account

  // reading the other account's balances tells the RPC the two go together, so its exit loads only once asked for
  useEffect(() => {
    if (screen === 'Exit') setExitsOpened((opened) => (opened.includes(picked) ? opened : [...opened, picked]))
  }, [screen, picked])

  return (
    <>
      {(screen === 'Exit' || (screen === 'Fund' && predictionsSponsor)) && (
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
          <Suspense fallback={<p className="hint">Loading…</p>}>
            <Fund main={main} account={accounts[name]} visible={showing('Fund', name)} onOpenPlan={onFunding} />
          </Suspense>
        </div>
      ))}
      <div hidden={screen !== 'Trade'}>
        <Trade pool={pool} alias={accounts.trading.signer} />
      </div>
      {predictionsSponsor && (
        <div hidden={screen !== 'Predictions'}>
          <Predictions
            alias={accounts.predictions.signer}
            sponsor={predictionsSponsor}
            visible={screen === 'Predictions'}
            onFund={() => {
              setPicked('predictions')
              onScreen('Fund')
            }}
          />
        </div>
      )}
      {exitsOpened.map((name) => (
        <div key={name} className="page" hidden={!showing('Exit', name)}>
          <Suspense fallback={<p className="hint">Loading…</p>}>
            <Exit main={main} funder={funder} account={accounts[name]} />
          </Suspense>
          {name === 'trading' && <DirectExit main={main} funder={funder} account={accounts.trading} pool={pool} />}
          <Seen main={main.address} account={accounts[name]} ownerRpc={ownerRpc} />
        </div>
      ))}
    </>
  )
}
