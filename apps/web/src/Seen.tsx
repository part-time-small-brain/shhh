import { walletLinks } from '@nameless/core'
import type { Address } from '@solana/kit'
import { useState } from 'react'
import { aliasRpc } from './chain.ts'
import { short } from './format.ts'
import { ownerRpc } from './owner.ts'
import { history, type SeenTx, summarize, touching } from './seen.ts'

type View = { wallet: SeenTx[]; account: SeenTx[]; shared: SeenTx[] }

export function Seen({ main, alias }: { main: Address; alias: Address }) {
  const [view, setView] = useState<View>()
  const [status, setStatus] = useState<string>()

  async function look() {
    setStatus('Reading the chain…')
    try {
      const [wallet, account] = await Promise.all([history(ownerRpc, main), history(aliasRpc, alias)])
      const shared = [...touching(wallet, await walletLinks(alias)), ...touching(account, await walletLinks(main))]
      setView({ wallet, account, shared })
      setStatus(undefined)
    } catch (error) {
      setStatus(`Could not read the chain: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  return (
    <section>
      <h2>What the chain sees</h2>
      <p>
        Your wallet's history is read on your wallet's RPC and your private account's on its own, so no provider gets both
        addresses from this panel. Last 20 transactions on each side.
      </p>
      <button onClick={() => void look()}>Look</button>
      {view && (
        <>
          {view.shared.length === 0 ? (
            <p className="green">No transaction in either history contains both your wallet and your private account.</p>
          ) : (
            <p className="red">
              {view.shared.length} transaction{view.shared.length === 1 ? '' : 's'} contain both your wallet and your private
              account, so anyone can link them: {view.shared.map((tx) => short(tx.signature)).join(', ')}.
            </p>
          )}
          <h3>Anyone looking at your wallet sees</h3>
          <Lines txs={view.wallet} />
          <h3>Anyone looking at your private account sees</h3>
          <Lines txs={view.account} />
          <p>
            Your private account's collateral and positions are public in the pool program. Privacy Cash deposits are
            labelled by analytics firms, and amounts plus timing can still narrow who you are in a small crowd.
          </p>
        </>
      )}
      {status && <p className="status">{status}</p>}
    </section>
  )
}

function Lines({ txs }: { txs: SeenTx[] }) {
  if (txs.length === 0) return <p>Nothing yet.</p>
  return (
    <ul>
      {txs.map((tx) => (
        <li key={tx.signature}>
          {tx.at ? new Date(tx.at).toLocaleString() : 'unknown time'}: {summarize(tx)}
        </li>
      ))}
    </ul>
  )
}
