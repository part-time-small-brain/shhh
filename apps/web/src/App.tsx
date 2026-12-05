import { type AliasSigner, deriveAlias } from '@nameless/core'
import type { Wallet } from '@wallet-standard/base'
import { lazy, Suspense, useEffect, useState } from 'react'
import { lookupTables } from './chain.ts'
import { ORIGIN } from './config.ts'
import { short } from './format.ts'
import { Trade } from './Trade.tsx'
import { screenWallet } from './owner.ts'
import { Seen } from './Seen.tsx'
import { connect, type MainWallet, watchWallets } from './wallet.ts'

const Fund = lazy(() => import('./Fund.tsx').then((module) => ({ default: module.Fund })))
const Exit = lazy(() => import('./Exit.tsx').then((module) => ({ default: module.Exit })))

export function App() {
  const [wallets, setWallets] = useState<Wallet[]>([])
  const [main, setMain] = useState<MainWallet>()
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
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <main>
      <header>
        <h1>nameless</h1>
        <p className="tagline">Trade Phoenix perps from a shared pool. Privacy from the public, not from the law.</p>
        {main && (
          <p className="ids">
            wallet <code>{short(main.address)}</code>
            {alias && (
              <>
                {' '}
                · private account <code>{short(alias.address)}</code>
              </>
            )}
          </p>
        )}
      </header>

      {!main && (
        <section>
          <h2>Connect your wallet</h2>
          <p>Our screening server checks your wallet against sanctions lists first, through Range. Range is an analytics firm: it learns that your wallet uses nameless. It runs apart from the server that later sponsors your private account, but we run both, and a proxy in front of both could see both, so you trust us not to join what they see. Your wallet only signs the message that creates your private account, the key message of each privacy rail plan, and its own deposits into the rail (funding, and SOL for an exit). It never appears in a trade.</p>
          {wallets.length === 0 && <p>No Solana wallet found in this browser.</p>}
          {wallets.map((wallet) => (
            <button
              key={wallet.name}
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const connected = await connect(wallet)
                  const refusal = await screenWallet(connected.address)
                  if (refusal) throw new Error(refusal)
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
          <h2>Create your private account</h2>
          <p>
            Your wallet signs a message for <code>{new URL(ORIGIN).host}</code> twice. The signature becomes the key of a
            new account that lives only in this tab. Anyone who gets that signature controls the account: only sign it on
            this site.
          </p>
          <button disabled={busy} onClick={() => run(async () => setAlias(await deriveAlias(main, ORIGIN, 0, lookupTables)))}>
            Sign and create
          </button>
        </section>
      )}

      {main && alias && (
        <>
          <Suspense fallback={<section>Loading the privacy rail…</section>}>
            <Fund main={main} alias={alias.address} />
          </Suspense>
          <Trade main={main.address} alias={alias} />
          <Suspense fallback={<section>Loading the privacy rail…</section>}>
            <Exit main={main} alias={alias} />
          </Suspense>
          <Seen main={main.address} alias={alias.address} />
        </>
      )}
      {error && <p className="error">{error}</p>}
    </main>
  )
}
