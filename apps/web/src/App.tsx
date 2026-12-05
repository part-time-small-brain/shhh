import { type AliasSigner, deriveAlias } from '@nameless/core'
import { createSolanaRpc } from '@solana/kit'
import type { Wallet } from '@wallet-standard/base'
import { lazy, Suspense, useEffect, useState } from 'react'
import { lookupTables } from './chain.ts'
import { ORIGIN, OWNER_RPC_URL } from './config.ts'
import { short } from './format.ts'
import { checkConnect, type Funder } from './owner.ts'
import { Seen } from './Seen.tsx'
import { Trade } from './Trade.tsx'
import { connect, type MainWallet, watchWallets } from './wallet.ts'

const Fund = lazy(() => import('./Fund.tsx').then((module) => ({ default: module.Fund })))
const Exit = lazy(() => import('./Exit.tsx').then((module) => ({ default: module.Exit })))
const ownerRpc = createSolanaRpc(OWNER_RPC_URL)
const STEPS = ['Connect', 'Fund', 'Trade', 'Exit']
const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

export function App() {
  const [wallets, setWallets] = useState<Wallet[]>([])
  const [attested, setAttested] = useState<boolean>()
  const [main, setMain] = useState<MainWallet>()
  const [funder, setFunder] = useState<Funder>()
  const [alias, setAlias] = useState<AliasSigner>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)

  useEffect(() => watchWallets(setWallets), [])

  async function run(step: () => Promise<void>) {
    setError(undefined)
    setBusy(true)
    try {
      await step()
    } catch (failure) {
      setError(message(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <main>
      <header>
        <div className="brand">
          <svg width="40" height="40" viewBox="0 0 40 40" aria-hidden="true">
            <defs>
              <linearGradient id="brand" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0" stopColor="#7390ff" />
                <stop offset="1" stopColor="#a36bff" />
              </linearGradient>
            </defs>
            <rect width="40" height="40" rx="11" fill="url(#brand)" />
            <path d="M13 27V13l14 14V13" stroke="#fff" strokeWidth="3.2" fill="none" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <div>
            <h1>nameless</h1>
            <p className="tagline">Trade Phoenix perps from a shared pool. Privacy from the public, not from the law.</p>
          </div>
        </div>
        {main && (
          <p className="ids">
            <span>
              wallet <code>{short(main.address)}</code>
            </span>
            {alias && (
              <span>
                private account <code>{short(alias.address)}</code>
              </span>
            )}
          </p>
        )}
        <ol className="steps">
          {STEPS.map((label, i) => (
            <li key={label} className={alias ? (i === 0 ? 'done' : 'current') : i === 0 ? 'current' : ''}>
              {alias && i > 0 ? (
                <a href={`#${label.toLowerCase()}`}>
                  <span className="num">{i + 1}</span>
                  {label}
                </a>
              ) : (
                <span>
                  <span className="num">{alias ? '✓' : i + 1}</span>
                  {label}
                </span>
              )}
            </li>
          ))}
        </ol>
      </header>

      {attested === undefined && (
        <section>
          <h2>
            <span className="step">1</span>Before you connect
          </h2>
          <p>
            I am not a resident or citizen of, or located in, the United States, Canada, the United Kingdom, Cuba, Iran, North
            Korea, Syria, Crimea, Donetsk or Luhansk, and I am not using a VPN or anything else to hide where I am.
          </p>
          <p>
            From a blocked region our servers refuse every request, withdrawals included. Your funds stay in the pool, which
            never pauses withdrawals: withdraw from an allowed region. nameless offers no other way.
          </p>
          <button onClick={() => setAttested(true)}>I confirm</button>
          <button className="secondary" onClick={() => setAttested(false)}>
            I can't confirm
          </button>
        </section>
      )}
      {attested === false && (
        <section>
          <p className="error">nameless is not available to you.</p>
        </section>
      )}

      {attested && !main && (
        <section>
          <h2>
            <span className="step">1</span>Connect your wallet
          </h2>
          <ul className="facts">
            <li>
              First, this browser checks your wallet, every account it shares and the wallet that funded it (as far back as its
              last 1,000 transactions) against the few Solana addresses OFAC lists (exact match, no exposure analysis). None of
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
                  setFunder({ found: await checkConnect(ownerRpc, connected) })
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
        <section>
          <h2>
            <span className="step">1</span>Create your private account
          </h2>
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

      {main && funder && alias && (
        <>
          <Suspense fallback={<section className="hint">Loading the privacy rail…</section>}>
            <Fund main={main} aliasSigner={alias} />
          </Suspense>
          <Trade main={main} funder={funder} alias={alias} />
          <Suspense fallback={<section className="hint">Loading the privacy rail…</section>}>
            <Exit main={main} funder={funder} alias={alias} />
          </Suspense>
          <Seen main={main.address} alias={alias.address} ownerRpc={ownerRpc} />
        </>
      )}
      {error && (
        <section>
          <p className="error">{error}</p>
        </section>
      )}
    </main>
  )
}
