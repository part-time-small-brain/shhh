import { type AliasSigner, deriveAlias } from '@shhh/core'
import { type Address, createSolanaRpc } from '@solana/kit'
import type { Wallet } from '@wallet-standard/base'
import { lazy, Suspense, useEffect, useState } from 'react'
import { lookupTables } from './chain.ts'
import { ORIGIN, OWNER_RPC_URL } from './config.ts'
import { DirectExit } from './DirectExit.tsx'
import { errorText, short } from './format.ts'
import { checkConnect } from './owner.ts'
import { Seen } from './Seen.tsx'
import { useDark } from './theme.ts'
import { Trade } from './Trade.tsx'
import { usePool } from './usePool.ts'
import { connect, type MainWallet, watchWallets } from './wallet.ts'
import './styles.css'

const Fund = lazy(() => import('./Fund.tsx').then((module) => ({ default: module.Fund })))
const Exit = lazy(() => import('./Exit.tsx').then((module) => ({ default: module.Exit })))
const ownerRpc = createSolanaRpc(OWNER_RPC_URL)
const SCREENS = ['Fund', 'Trade', 'Exit'] as const
type Screen = (typeof SCREENS)[number]

export function App() {
  const [wallets, setWallets] = useState<Wallet[]>([])
  const [attested, setAttested] = useState<boolean>()
  const [main, setMain] = useState<MainWallet>()
  const [funder, setFunder] = useState<Address>()
  const [alias, setAlias] = useState<AliasSigner>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [screen, setScreen] = useState<Screen>('Fund')
  const [dark, switchTheme] = useDark()
  const [fundingOpen, setFundingOpen] = useState(false)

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
        {alias && (
          <nav aria-label="Screens">
            {SCREENS.map((name) => (
              <button key={name} aria-current={name === screen ? 'page' : undefined} onClick={() => setScreen(name)}>
                {name}
                {name === 'Fund' && fundingOpen && ' (in progress)'}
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

      {main && !alias && (
        <section className="start">
          <h1>Create your private account.</h1>
          <p>
            Your wallet signs a message for <code>{new URL(ORIGIN).host}</code> twice. The signature becomes the key of a
            new account that lives only in this tab.
          </p>
          <p className="warn">Anyone who gets that signature controls the account: only sign it on this site.</p>
          <button disabled={busy} onClick={() => run(async () => setAlias(await deriveAlias(main, ORIGIN, 0, lookupTables)))}>
            Sign and create
          </button>
        </section>
      )}

      {main && alias && <Screens screen={screen} main={main} funder={funder} alias={alias} onFundingOpen={setFundingOpen} />}
      {error && (
        <section className="start">
          <p className="error">{error}</p>
        </section>
      )}
    </div>
  )
}

type ScreensProps = { screen: Screen; main: MainWallet; funder: Address | undefined; alias: AliasSigner; onFundingOpen: (open: boolean) => void }

function Screens({ screen, main, funder, alias, onFundingOpen }: ScreensProps) {
  const pool = usePool(alias.address)
  return (
    <>
      <div hidden={screen !== 'Fund'}>
        <Suspense fallback={<p className="hint">Loading…</p>}>
          <Fund main={main} aliasSigner={alias} visible={screen === 'Fund'} onOpenPlan={onFundingOpen} />
        </Suspense>
      </div>
      <div hidden={screen !== 'Trade'}>
        <Trade pool={pool} alias={alias} />
      </div>
      <div className="page" hidden={screen !== 'Exit'}>
        <Suspense fallback={<p className="hint">Loading…</p>}>
          <Exit main={main} funder={funder} alias={alias} />
        </Suspense>
        <DirectExit main={main} funder={funder} alias={alias} pool={pool} />
        <Seen main={main.address} alias={alias.address} ownerRpc={ownerRpc} />
      </div>
    </>
  )
}
