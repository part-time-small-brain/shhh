import { walletLinks } from '@shhh/core'
import { userAccount } from '@shhh/sdk'
import type { Address } from '@solana/kit'
import { useState } from 'react'
import type { Account } from './accounts.ts'
import { aliasRpc } from './chain.ts'
import { SHARED_RPC_REASON } from './config.ts'
import { errorText } from './format.ts'
import { type History, history, linkedSignatures, poolAccountHistory, type SeenTx, summarize, verdict, walletSince, withLiquidations } from './seen.ts'

const SHOWN = 20

type View = { wallet: History; account: History; result: ReturnType<typeof verdict> }

export function Seen({ main, account: { name, signer }, ownerRpc }: { main: Address; account: Account; ownerRpc: Parameters<typeof history>[0] }) {
  const alias = signer.address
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
      setView({ wallet, account, result: verdict(wallet, account, shared, SHARED_RPC_REASON) })
      setStatus(undefined)
    } catch (error) {
      setStatus(`Could not read the chain: ${errorText(error)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="seen">
      <div>
        {SHARED_RPC_REASON && <p className="warn">{SHARED_RPC_REASON}</p>}
        <p className="hint">Checks the last 300 transactions of your wallet and this account for a link. Needs RPCs that keep full history.</p>
        <button disabled={busy} onClick={() => void look()}>
          Check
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
              {name === 'trading' ? "Your private account's collateral and positions are public in the pool program." : 'Every bet this account makes is public.'} Deposits into a
              privacy rail are labelled by analytics firms, and amounts plus timing can still narrow who you are in a small crowd.
            </p>
          </>
        )}
        {status && <p className="status">{status}</p>}
      </div>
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
