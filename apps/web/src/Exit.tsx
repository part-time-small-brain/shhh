import { type AliasSigner, exitRefusal, grossFor, planFunding, type PrivacyLevel } from '@nameless/core'
import { privacyCash } from '@nameless/rails'
import { type Address, address, isAddress } from '@solana/kit'
import { Connection } from '@solana/web3.js'
import { useEffect, useState } from 'react'
import { aliasBalances, sponsorSigner } from './chain.ts'
import { ALIAS_RPC_URL, EXIT_RPC_URL, ORIGIN, OWNER_RPC_URL, sameProvider } from './config.ts'
import { parseAmount, usd } from './format.ts'
import { GAS, gasChunks, gasDeposit, sol } from './gas.ts'
import { earliestFunder } from './owner.ts'
import { LEVELS, usePlan } from './plan.ts'
import { PlanPreview } from './PlanPreview.tsx'
import { aliasRailOwner, mainRailOwner } from './railOwners.ts'
import type { MainWallet } from './wallet.ts'

const GAS_NEEDED = 5_000_000n
const KEYS = `${ORIGIN}/circuit2/transaction2`
const CHECKLIST = [
  'Proof made in this browser: yes',
  "Exit withdrawals use a third RPC host, apart from your wallet's and private account's: yes",
  'The Privacy Cash relayer sees your IP and both sides: a VPN hides your IP from it, but our region rule applies to where you are, not where a VPN exits',
  'Range, which runs our sanctions check, knows your wallet uses nameless',
  "Our screening server saw your wallet and our sponsor your private account; we run both, keep no logs, and a proxy in front of both could see both",
]

const owner = new Connection(OWNER_RPC_URL, 'confirmed')
const aliasRpc = new Connection(ALIAS_RPC_URL, 'confirmed')
export function Exit({ main, alias }: { main: MainWallet; alias: AliasSigner }) {
  const exitUrl = EXIT_RPC_URL
  if (!exitUrl) return <ExitUnavailable reason="Set VITE_EXIT_RPC_URL to a third RPC provider to exit through Privacy Cash." />
  if ([OWNER_RPC_URL, ALIAS_RPC_URL].some((url) => sameProvider(url, exitUrl))) {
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
  const [gasLater, setGasLater] = useState(true)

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

      {(needsGas || (gas.ops.length > 0 && !gas.finished)) && (
        <>
          <h3>1. SOL for the deposit fee</h3>
          <p>
            Privacy Cash makes the depositor pay its own fee, so your private account needs a little SOL. Your wallet deposits
            0.03 to 0.05 SOL into Privacy Cash and {sol(GAS)} arrives at your private account; the rest stays in Privacy Cash
            under this plan.
          </p>
          <p className="warn">
            This step can itself link your wallet to your private account: both transfers are public, and every nameless exit
            receives exactly {sol(GAS)}. Privacy Cash's relayer sees both your wallet and your private account in this step,
            whatever the wait. Privacy score: not measured, since we only track Privacy Cash's USDC deposits. Right
            away is red: anyone can match the two by timing. A 30 to 90 minute wait makes the match weaker, not safe.
          </p>
          {gas.ops.length === 0 && (
            <div className="row">
              <button className={gasLater ? '' : 'selected'} onClick={() => {
                  setGasLater(false)
                  gas.clearPlan()
                }}>
                Right away
              </button>
              <button className={gasLater ? 'selected' : ''} onClick={() => {
                  setGasLater(true)
                  gas.clearPlan()
                }}>
                After 30 to 90 minutes, keep this tab open
              </button>
            </div>
          )}
          {gas.ops.length === 0 && !gas.plan && (
            <button
              disabled={busy}
              onClick={() => {
                const deposit = gasDeposit()
                gas.preview(deposit, (terms) => gasChunks(terms, deposit, gasLater), false)
              }}
            >
              Preview the SOL fee
            </button>
          )}
          {gas.ops.length === 0 && gas.plan && (
            <>
              <p>
                Rail fee: {sol(grossFor(GAS, gas.plan.terms.fee) - GAS)}. Arrives{' '}
                {gas.plan.chunks[0]!.atMs === 0 ? 'right away' : `after ${Math.round(gas.plan.chunks[0]!.atMs / 60_000)} min`}.
              </p>
              <button disabled={busy} onClick={gas.start}>
                Deposit {sol(gas.plan.deposit)} from your wallet and start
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
                  <PlanPreview plan={exit.plan} checklist={CHECKLIST} />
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
      {plan.refused && (
        <p className="warn">
          Privacy Cash refused a withdrawal in this plan. The funds stay in Privacy Cash under this plan; this app cannot
          send them elsewhere yet.
        </p>
      )}
      {plan.stalled && (
        <>
          <p>The deposit did not go through, so nothing moved.</p>
          <button disabled={plan.busy} onClick={plan.discard}>
            Start over
          </button>
        </>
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
