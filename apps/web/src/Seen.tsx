import { walletLinks } from '@nameless/core'
import type { Address } from '@solana/kit'
import { useState } from 'react'
import { aliasRpc } from './chain.ts'
import { ALIAS_RPC_URL, OWNER_RPC_URL } from './config.ts'
import { ownerRpc } from './owner.ts'
import { type History, history, type SeenTx, summarize, touching, verdict } from './seen.ts'

const SHOWN = 20

type View = { wallet: History; account: History; result: ReturnType<typeof verdict> }

export function Seen({ main, alias }: { main: Address; alias: Address }) {
  const [view, setView] = useState<View>()
  const [status, setStatus] = useState<string>()

  async function look() {
    if (new URL(ALIAS_RPC_URL).host === new URL(OWNER_RPC_URL).host) {
      return setStatus('Your wallet and private account use the same RPC host, so this panel would hand it both histories. Use different providers.')
    }
    setStatus('Reading the chain…')
    try {
      const account = await history(aliasRpc, alias)
      const first = account.txs.reduce((earliest, tx) => Math.min(earliest, tx.at ?? earliest), Date.now())
      const wallet = await history(ownerRpc, main, account.complete ? first : undefined)
      const linking = [...touching(wallet.txs, await walletLinks(alias)), ...touching(account.txs, await walletLinks(main))]
      const shared = [...new Set(linking.map((tx) => tx.signature))]
      setView({ wallet, account, result: verdict(wallet, account, shared) })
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
        addresses from this panel. The check covers your private account's whole history and your wallet's back to it, up
        to 300 transactions each.
      </p>
      <button onClick={() => void look()}>Look</button>
      {view && (
        <>
          <p className={view.result.level}>{view.result.text}</p>
          <h3>Anyone looking at your wallet sees</h3>
          <Lines txs={view.wallet.txs} />
          <h3>Anyone looking at your private account sees</h3>
          <Lines txs={view.account.txs} />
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
      {txs.slice(0, SHOWN).map((tx) => (
        <li key={tx.signature}>
          {tx.at ? new Date(tx.at).toLocaleString() : 'unknown time'}: {summarize(tx)}
        </li>
      ))}
    </ul>
  )
}
