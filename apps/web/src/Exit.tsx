import { type AliasSigner, exitRefusal, grossFor, planFunding, type PrivacyLevel } from '@nameless/core'
import { privacyCash } from '@nameless/rails'
import { type Address, address, isAddress } from '@solana/kit'
import { Connection } from '@solana/web3.js'
import { useEffect, useState } from 'react'
import { aliasBalances, sponsorSigner } from './chain.ts'
import { ALIAS_RPC_URL, EXIT_RPC_URL, ORIGIN, OWNER_RPC_URL } from './config.ts'
import { parseAmount, usd } from './format.ts'
import { earliestFunder } from './owner.ts'
import { LEVELS, usePlan } from './plan.ts'
import { aliasRailOwner, mainRailOwner } from './railOwners.ts'
import type { MainWallet } from './wallet.ts'

const GAS_DEPOSIT = 30_000_000n
const GAS = 10_000_000n
// the SDK refuses a USDC deposit unless its signer holds 0.002 SOL; the rest pays the fee and the deposit's new accounts
const GAS_NEEDED = 5_000_000n
const KEYS = `${ORIGIN}/circuit2/transaction2`

const owner = new Connection(OWNER_RPC_URL, 'confirmed')
const aliasRpc = new Connection(ALIAS_RPC_URL, 'confirmed')
const host = (url: string) => new URL(url).host
const sol = (lamports: bigint) => `${Number(lamports) / 1e9} SOL`

export function Exit({ main, alias }: { main: MainWallet; alias: AliasSigner }) {
  const exitUrl = EXIT_RPC_URL
  if (!exitUrl) return <ExitUnavailable reason="Set VITE_EXIT_RPC_URL to a third RPC provider to exit through Privacy Cash." />
  if ([OWNER_RPC_URL, ALIAS_RPC_URL].some((url) => host(url) === host(exitUrl))) {
    return <ExitUnavailable reason="VITE_EXIT_RPC_URL must use a different provider than your wallet's and your private account's RPC." />
  }
  return <ExitFlow main={main} alias={alias} exitRpc={new Connection(exitUrl, 'confirmed')} />
}

function ExitUnavailable({ reason }: { reason: string }) {
  return (
    <section>
      <h2>Exit through Privacy Cash</h2>
      <p className="warn">{reason}</p>
    </section>
  )
}

function ExitFlow({ main, alias, exitRpc }: { main: MainWallet; alias: AliasSigner; exitRpc: Connection }) {
  const [balances, setBalances] = useState<{ lamports: bigint; usdc: bigint }>()
  const [destination, setDestination] = useState('')
  const [checked, setChecked] = useState<Address>()
  const [refusal, setRefusal] = useState<string>()
  const [amount, setAmount] = useState('')
  const [level, setLevel] = useState<PrivacyLevel>('balanced')

  const gas = usePlan('nameless-exit-gas', {
    open: (plan) =>
      privacyCash.open(mainRailOwner(main), {
        connections: { owner, recipient: aliasRpc },
        keyBasePath: KEYS,
        keepOut: [alias.address],
        origin: ORIGIN,
        plan,
        token: 'SOL',
      }),
    to: alias.address,
    owner,
    recipient: aliasRpc,
  })
  const exit = usePlan('nameless-exit', {
    open: (plan) =>
      privacyCash.open(aliasRailOwner(alias), {
        connections: { owner: aliasRpc, recipient: exitRpc },
        keyBasePath: KEYS,
        keepOut: [main.address],
        origin: ORIGIN,
        plan,
        token: 'USDC',
      }),
    to: checked,
    owner: aliasRpc,
    recipient: exitRpc,
  })

  useEffect(() => {
    aliasBalances(alias.address).then(setBalances, () => setBalances(undefined))
  }, [alias.address, gas.ops, exit.ops])

  async function check() {
    setChecked(undefined)
    setRefusal(undefined)
    const wallet = address(destination.trim())
    const reason = await exitRefusal(wallet, {
      main: main.address,
      alias: alias.address,
      mainFunder: await earliestFunder(main.address),
      seen: [(await sponsorSigner()).address],
    })
    if (reason) setRefusal(`Refused: ${reason}. Exit to a fresh wallet that never touched your main wallet.`)
    else setChecked(wallet)
  }

  const needsGas = balances !== undefined && balances.lamports < GAS_NEEDED && exit.ops.length === 0
  const deposit = parseAmount(amount, 6)
  const busy = gas.busy || exit.busy

  return (
    <section>
      <h2>Exit through Privacy Cash</h2>
      <p>
        Your private account deposits USDC into Privacy Cash, then Privacy Cash pays round amounts to a fresh wallet, so
        nothing on-chain links the two. Withdraw from the pool to your private account first. That deposit from your
        private account is public.
      </p>
      {balances && (
        <p>
          Private account wallet: {usd(balances.usdc)} USDC, {sol(balances.lamports)}.
        </p>
      )}

      {(needsGas || gas.ops.length > 0) && !gas.finished && (
        <>
          <h3>1. SOL for the deposit fee</h3>
          <p>
            Privacy Cash makes the depositor pay its own fee, so your private account needs a little SOL. Your wallet deposits{' '}
            {sol(GAS_DEPOSIT)} into Privacy Cash and {sol(GAS)} arrives at your private account; the rest stays in Privacy Cash
            under this plan. Your wallet's SOL deposit is public, and doing it right before an exit lets timing narrow things
            down in a small crowd.
          </p>
          {gas.ops.length === 0 && !gas.plan && (
            <button disabled={busy} onClick={() => gas.preview(GAS_DEPOSIT, () => [{ amount: GAS, atMs: 0 }])}>
              Preview the SOL fee
            </button>
          )}
          {gas.ops.length === 0 && gas.plan && (
            <>
              <p>Rail fee: {sol(grossFor(GAS, gas.plan.terms.fee) - GAS)}.</p>
              <button disabled={busy} onClick={gas.start}>
                Deposit {sol(GAS_DEPOSIT)} from your wallet and start
              </button>
            </>
          )}
          <Ops plan={gas} format={sol} to="To your private account" />
        </>
      )}

      {!needsGas && (gas.ops.length === 0 || gas.finished) && (
        <>
          <h3>{gas.ops.length > 0 ? '2. ' : ''}Exit</h3>
          <input placeholder="fresh wallet address" value={destination} onChange={(event) => setDestination(event.target.value)} />
          <button disabled={busy || !isAddress(destination.trim())} onClick={() => void check().catch((error: unknown) => setRefusal(String(error)))}>
            Check this wallet
          </button>
          {refusal && <p className="error">{refusal}</p>}
          {checked && <p>Withdrawals go to <code>{checked}</code>.</p>}
          {exit.ops.length === 0 && (
            <>
              <input placeholder="USDC to deposit" value={amount} onChange={(event) => setAmount(event.target.value)} />
              <div className="row">
                {LEVELS.map((option) => (
                  <button
                    key={option.level}
                    className={option.level === level ? 'selected' : ''}
                    onClick={() => {
                      setLevel(option.level)
                      exit.clearPlan()
                    }}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              <p>{LEVELS.find((option) => option.level === level)?.spacing}</p>
              {!exit.plan && (
                <button
                  disabled={busy || !checked || !deposit || !balances || deposit > balances.usdc}
                  onClick={() => exit.preview(deposit!, (terms) => planFunding(deposit!, level, terms))}
                >
                  Preview fees and timing
                </button>
              )}
              {exit.plan && (
                <>
                  <p>
                    Arrives at the fresh wallet: {usd(exit.plan.chunks.reduce((sum, chunk) => sum + chunk.amount, 0n))} in{' '}
                    {exit.plan.chunks.length} round amounts. Rail fees:{' '}
                    {usd(exit.plan.chunks.reduce((sum, chunk) => sum + grossFor(chunk.amount, exit.plan!.terms.fee) - chunk.amount, 0n))}.
                    Left in Privacy Cash under this plan:{' '}
                    {usd(exit.plan.deposit - exit.plan.chunks.reduce((sum, chunk) => sum + grossFor(chunk.amount, exit.plan!.terms.fee), 0n))}.
                  </p>
                  <button disabled={busy || !checked} onClick={exit.start}>
                    Deposit {usd(exit.plan.deposit)} from your private account and start
                  </button>
                </>
              )}
            </>
          )}
          <Ops plan={exit} format={usd} to="To the fresh wallet" needs={checked ? undefined : 'Check the destination wallet to continue.'} />
        </>
      )}
      {gas.status && <p className="status">{gas.status}</p>}
      {exit.status && <p className="status">{exit.status}</p>}
    </section>
  )
}

function Ops({
  plan,
  format,
  to,
  needs,
}: {
  plan: ReturnType<typeof usePlan>
  format: (amount: bigint) => string
  to: string
  needs?: string | undefined
}) {
  if (plan.ops.length === 0) return null
  return (
    <>
      <table>
        <tbody>
          {plan.ops.map((op) => (
            <tr key={op.id}>
              <td>{op.action.kind === 'deposit' ? 'Deposit into Privacy Cash' : to}</td>
              <td>{format(op.action.amount)}</td>
              <td>{op.state}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {plan.unknown && (
        <button disabled={plan.busy} onClick={plan.settle}>
          Check what happened
        </button>
      )}
      {!plan.unknown && plan.pending && (
        <>
          {needs && <p>{needs}</p>}
          <button disabled={plan.busy || needs !== undefined} onClick={plan.resume}>
            Continue
          </button>
        </>
      )}
    </>
  )
}
