import { sameProvider, walletLinks } from '@shhh/core'
import { userAccount } from '@shhh/sdk'
import type { Address } from '@solana/kit'
import { useState } from 'react'
import { aliasRpc } from './chain.ts'
import { ALIAS_RPC_URL, OWNER_RPC_URL } from './config.ts'
import { errorText } from './format.ts'
import { type History, history, linkedSignatures, poolAccountHistory, type SeenTx, summarize, verdict, walletSince, withLiquidations } from './seen.ts'

const SHOWN = 20
const SHARED_PROVIDER = sameProvider(ALIAS_RPC_URL, OWNER_RPC_URL)

type View = { wallet: History; account: History; result: ReturnType<typeof verdict> }

export function Seen({ main, alias, ownerRpc }: { main: Address; alias: Address; ownerRpc: Parameters<typeof history>[0] }) {
  const [view, setView] = useState<View>()
  const [status, setStatus] = useState<string>()
  const [busy, setBusy] = useState(false)

  async function look() {
    setView(undefined)
    setBusy(true)
    setStatus('Reading the chain…')
    try {
      const pda = await userAccount(alias)
      const [own, poolAccount] = await Promise.all([history(aliasRpc, alias), poolAccountHistory(aliasRpc, pda)])
      const account = withLiquidations(own, poolAccount, pda)
      const wallet = await history(ownerRpc, main, walletSince(account))
      const shared = linkedSignatures(wallet, account, await walletLinks(main), await walletLinks(alias))
      setView({ wallet, account, result: verdict(wallet, account, shared) })
      setStatus(undefined)
    } catch (error) {
      setStatus(`Could not read the chain: ${errorText(error)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section>
      <h2>
        <span className="step">
          <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.4">
            <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" />
            <circle cx="12" cy="12" r="3" />
          </svg>
        </span>
        What the chain sees
      </h2>
      {SHARED_PROVIDER && (
        <p className="warn">
          One RPC provider serves both your wallet and your private account in this app: it sees both from the same IP and
          can link them, whatever this panel says about the chain. The rest of the app already sends it both, so this panel
          reads both histories through it too.
        </p>
      )}
      <p>
        {!SHARED_PROVIDER &&
          "Your wallet's history is read on your wallet's RPC and your private account's on its own, so no provider gets both addresses from this panel. "}
        The check covers your private account's whole history and your wallet's back to an hour
        before it, up to 300 transactions each for the address and for its USDC account. Both RPCs must keep full history:
        one that drops old transactions makes this check look more complete than it is.
      </p>
      <button disabled={busy} onClick={() => void look()}>
        Look
      </button>
      {view && (
        <>
          <div className={`score ${view.result.level}`}>
            <span className={`badge ${view.result.level}`}>{view.result.level}</span>
            <p>{view.result.text}</p>
          </div>
          <h3>Anyone looking at your wallet sees</h3>
          <Lines txs={view.wallet.txs} />
          <h3>Anyone looking at your private account sees</h3>
          <Lines txs={view.account.txs} />
          <p>
            Your private account's collateral and positions are public in the pool program. Deposits into a privacy
            rail are labelled by analytics firms, and amounts plus timing can still narrow who you are in a small crowd.
          </p>
        </>
      )}
      {status && <p className="status">{status}</p>}
    </section>
  )
}

function Lines({ txs }: { txs: SeenTx[] }) {
  if (txs.length === 0) return <p className="hint">Nothing yet.</p>
  return (
    <ul className="seen-lines">
      {txs.slice(0, SHOWN).map((tx) => (
        <li key={tx.signature}>
          <time>{tx.at ? new Date(tx.at).toLocaleString() : 'unknown time'}</time>
          <span>{summarize(tx)}</span>
        </li>
      ))}
    </ul>
  )
}
