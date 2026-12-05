import { type AliasSigner, deriveAlias, sanctionsRefusal } from '@nameless/core'
import { createSolanaRpc } from '@solana/kit'
import type { Wallet } from '@wallet-standard/base'
import { lazy, Suspense, useEffect, useState } from 'react'
import { lookupTables } from './chain.ts'
import { ORIGIN, OWNER_RPC_URL } from './config.ts'
import { short } from './format.ts'
import { earliestFunder, type Funder } from './owner.ts'
import { Seen } from './Seen.tsx'
import { Trade } from './Trade.tsx'
import { connect, type MainWallet, watchWallets } from './wallet.ts'

const Fund = lazy(() => import('./Fund.tsx').then((module) => ({ default: module.Fund })))
const Exit = lazy(() => import('./Exit.tsx').then((module) => ({ default: module.Exit })))
const ownerRpc = createSolanaRpc(OWNER_RPC_URL)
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

      {attested === undefined && (
        <section>
          <h2>Before you connect</h2>
          <p>
            I am not a resident or citizen of, or located in, the United States, Canada, the United Kingdom, Cuba, Iran, North
            Korea, Syria, Crimea, Donetsk or Luhansk, and I am not using a VPN or anything else to hide where I am.
          </p>
          <p>
            From a blocked region our servers refuse every request, withdrawals included. Your funds stay in the pool, which
            never pauses withdrawals: withdraw from an allowed region. nameless offers no other way.
          </p>
          <button onClick={() => setAttested(true)}>I confirm</button> <button onClick={() => setAttested(false)}>I can't confirm</button>
        </section>
      )}
      {attested === false && <p className="error">nameless is not available to you.</p>}

      {attested && !main && (
        <section>
          <h2>Connect your wallet</h2>
          <p>First, this browser checks your wallet, every account it shares and the wallet that first funded it against the app's copy of OFAC's sanctioned Solana addresses. None of our servers sees your wallet. Privacy Cash screens deposits on its side. Your wallet only signs the message that creates your private account, the key message of each privacy rail plan, and its own deposits into the rail (funding, and SOL for an exit). It never appears in a trade.</p>
          {wallets.length === 0 && <p>No Solana wallet found in this browser.</p>}
          {wallets.map((wallet) => (
            <button
              key={wallet.name}
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const connected = await connect(wallet)
                  const fundedBy = await earliestFunder(ownerRpc, connected.address).then((found) => ({ found }), (error: unknown) => ({ error: message(error) }))
                  const refusal = sanctionsRefusal([connected.address, ...connected.accounts, 'found' in fundedBy ? fundedBy.found : undefined])
                  if (refusal) throw new Error(`${refusal}, so nameless will not continue.`)
                  setFunder(fundedBy)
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

      {main && funder && alias && (
        <>
          <Suspense fallback={<section>Loading the privacy rail…</section>}>
            <Fund main={main} alias={alias.address} />
          </Suspense>
          <Trade main={main} funder={funder} alias={alias} />
          <Suspense fallback={<section>Loading the privacy rail…</section>}>
            <Exit main={main} funder={funder} alias={alias} />
          </Suspense>
          <Seen main={main.address} alias={alias.address} ownerRpc={ownerRpc} />
        </>
      )}
      {error && <p className="error">{error}</p>}
    </main>
  )
}
