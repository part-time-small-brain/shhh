import { type AliasSigner, deriveAlias } from '@nameless/core'
import { createSolanaRpc } from '@solana/kit'
import type { Wallet } from '@wallet-standard/base'
import { lazy, Suspense, useEffect, useState } from 'react'
import { lookupTables } from './chain.ts'
import { ORIGIN, OWNER_RPC_URL } from './config.ts'
import { short } from './format.ts'
import { earliestFunder, type Funder, screenWallet } from './owner.ts'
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
          <p>Our screening server checks your wallet against sanctions lists first, through Range. Range is an analytics firm: it learns that your wallet uses nameless, but not your IP. It runs apart from the server that later sponsors your private account, but we run both, and the proxy in front of both (such as Cloudflare) sees both, so you trust us and it not to join what they see. Your wallet only signs the message that creates your private account, the key message of each privacy rail plan, its own deposits into the rail (funding, and SOL for an exit), and with Cloak the plan's key registration and each withdrawal request. It never appears in a trade.</p>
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
                  setFunder(await earliestFunder(ownerRpc, connected.address).then((found) => ({ found }), (error: unknown) => ({ error: message(error) })))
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
