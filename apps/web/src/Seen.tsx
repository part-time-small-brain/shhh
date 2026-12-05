import { walletLinks } from '@nameless/core'
import { userAccount } from '@nameless/sdk'
import type { Address } from '@solana/kit'
import { useState } from 'react'
import { aliasRpc } from './chain.ts'
import { ALIAS_RPC_URL, OWNER_RPC_URL, sameProvider } from './config.ts'
import { type History, history, linkedSignatures, poolAccountHistory, type SeenTx, summarize, verdict, walletSince, withLiquidations } from './seen.ts'

const SHOWN = 20

type View = { wallet: History; account: History; result: ReturnType<typeof verdict> }

export function Seen({ main, alias, ownerRpc }: { main: Address; alias: Address; ownerRpc: Parameters<typeof history>[0] }) {
  const [view, setView] = useState<View>()
  const [status, setStatus] = useState<string>()
  const [busy, setBusy] = useState(false)

  async function look() {
    if (sameProvider(ALIAS_RPC_URL, OWNER_RPC_URL)) {
      return setStatus('Your wallet and private account use the same RPC provider, so this panel would hand it both histories. Use different providers.')
    }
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
      setStatus(`Could not read the chain: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section>
      <h2>What the chain sees</h2>
      <p>
        Your wallet's history is read on your wallet's RPC and your private account's on its own, so no provider gets both
        addresses from this panel. The check covers your private account's whole history and your wallet's back to an hour
        before it, up to 300 transactions each for the address and for its USDC account. Both RPCs must keep full history:
        one that drops old transactions makes this check look more complete than it is.
      </p>
      <button disabled={busy} onClick={() => void look()}>
        Look
      </button>
      {view && (
        <>
          <p className={view.result.level}>{view.result.text}</p>
          <h3>Anyone looking at your wallet sees</h3>
          <Lines txs={view.wallet.txs} />
          <h3>Anyone looking at your private account sees</h3>
          <Lines txs={view.account.txs} />
          <p>
            Your private account's collateral and positions are public in the pool program. Privacy Cash and Cloak
            deposits are labelled by analytics firms, and amounts plus timing can still narrow who you are in a small crowd.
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
