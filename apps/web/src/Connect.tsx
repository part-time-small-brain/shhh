import { type AliasSigner, deriveAliases } from '@shhh/core'
import { type Address, createSolanaRpc } from '@solana/kit'
import type { Wallet } from '@wallet-standard/base'
import { useEffect, useRef, useState } from 'react'
import type { Account, AccountName } from './accounts.ts'
import { lookupTables } from './chain.ts'
import { ORIGIN, OWNER_RPC_URL } from './config.ts'
import { cancelled, errorText } from './format.ts'
import { checkConnect } from './owner.ts'
import { StepTitle } from './StepTitle.tsx'
import { connect, type MainWallet, watchWallets } from './wallet.ts'

export type Session = { main: MainWallet; funder: Address | undefined; accounts: Record<AccountName, Account> }

export const ownerRpc = createSolanaRpc(OWNER_RPC_URL)

type Props = { closing: boolean; refused: boolean; onRefuse: () => void; onConnected: (session: Session) => void }

export function Connect({ closing, refused, onRefuse, onConnected }: Props) {
  const [wallets, setWallets] = useState<Wallet[]>([])
  const [attested, setAttested] = useState(false)
  const [wallet, setWallet] = useState<Omit<Session, 'accounts'>>()
  const [problem, setProblem] = useState<{ text: string; serious: boolean }>()
  const [busy, setBusy] = useState(false)

  const left = useRef(false)

  useEffect(() => watchWallets(setWallets), [])
  useEffect(() => {
    left.current = closing
    return () => {
      left.current = true
    }
  }, [closing])

  async function create({ main, funder }: Omit<Session, 'accounts'>) {
    const accounts = accountsOf(await deriveAliases(main, ORIGIN, 0, lookupTables))
    if (!left.current) onConnected({ main, funder, accounts })
  }

  async function run(step: () => Promise<void>) {
    setProblem(undefined)
    setBusy(true)
    try {
      await step()
    } catch (error) {
      setProblem(cancelled(error) ? { text: "You cancelled in your wallet. Try again when you're ready.", serious: false } : { text: errorText(error), serious: true })
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      {!refused && !attested && (
        <>
          <StepTitle>Before you connect.</StepTitle>
          <p>
            I am not a resident or citizen of, or located in, the United States, Canada, the United Kingdom, Cuba, Iran, North Korea, Syria, Russia, Belarus, Crimea, Donetsk,
            Luhansk or the occupied parts of Kherson and Zaporizhzhia, and I am not using a VPN or anything else to hide where I am.
          </p>
          <div className="actions">
            <button onClick={() => setAttested(true)}>I confirm</button>
            <button className="secondary" onClick={onRefuse}>
              I can't confirm
            </button>
          </div>
        </>
      )}
      {refused && <StepTitle>shhh is not available to you.</StepTitle>}

      {attested && !wallet && (
        <>
          <StepTitle>Connect your wallet.</StepTitle>
          <p>It pays into a privacy service and signs a few messages. It never appears in a trade, and our servers never see it.</p>
          {wallets.length === 0 && <p>No Solana wallet found in this browser.</p>}
          <div className="actions">
            {wallets.map((option) => (
              <button
                key={option.name}
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    const main = await connect(option)
                    setWallet({ main, funder: await checkConnect(ownerRpc, main) })
                  })
                }
              >
                {option.name}
              </button>
            ))}
          </div>
        </>
      )}

      {wallet && (
        <>
          <StepTitle>Create your private accounts.</StepTitle>
          <div className="actions">
            <button disabled={busy} onClick={() => run(() => create(wallet))}>
              Sign and create
            </button>
          </div>
        </>
      )}
      {problem && (
        <p role="status" className={problem.serious ? 'error' : ''}>
          {problem.text}
        </p>
      )}
    </>
  )
}

function accountsOf({ perps, predictions }: { perps: AliasSigner; predictions: AliasSigner }): Session['accounts'] {
  return {
    trading: { name: 'trading', signer: perps, other: predictions.address },
    predictions: { name: 'predictions', signer: predictions, other: perps.address },
  }
}
