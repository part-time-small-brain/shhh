import { grossFor, type PrivacyLevel, sameProvider, usdcAccountRefusal } from '@shhh/core'
import { openJournal, type RailId } from '@shhh/rails'
import { ata, poolKeys, USDC_MINT, withdraw } from '@shhh/sdk'
import { type Address, address, createSolanaRpc, isAddress } from '@solana/kit'
import { Connection, PublicKey } from '@solana/web3.js'
import { useEffect, useRef, useState } from 'react'
import type { Account } from './accounts.ts'
import { assertFreshExit, sendSponsored } from './chain.ts'
import { ALIAS_RPC_URL, EXIT_RPC_URL, NIMBUS_GATEWAY_TOKEN, OWNER_RPC_URL, SHARED_RPC_REASON } from './config.ts'
import { Crowd } from './Crowd.tsx'
import { errorText, sol, usd } from './format.ts'
import { GAS, gasChunks, gasDeposit } from './gas.ts'
import { destinationPayers } from './owner.ts'
import { PlanList } from './PlanList.tsx'
import { PlanForm } from './PlanForm.tsx'
import { answerWithin, type Checked, checkedFor, exitNeedsGas, offeredRails, refreshEvery, relayerCreatesAccount } from './plans.ts'
import { coverFromPool, cannotMoveIn, poolCost } from './PoolMove.tsx'
import type { Plan } from './quote.ts'
import { exitNote, SHARED_EXIT_RPC } from './railCopy.ts'
import { aliasRailOwner, mainRailOwner } from './railOwners.ts'
import { openRail } from './rails.ts'
import { usePlans, walletBalances } from './usePlans.ts'
import type { Pool } from './usePool.ts'
import type { MainWallet } from './wallet.ts'

const EXIT_RPC_WAIT_MS = 10_000
const BALANCE_REFRESH_MS = 30_000
const CHECK_WAIT_MS = 400
const GAS_TIMES = [
  { later: true, label: 'In 30 to 90 minutes', more: 'Safer: harder to match your wallet to this account by timing' },
  { later: false, label: 'Right away', more: 'Anyone can match your wallet to this account by timing' },
]
const EXIT_RAILS = offeredRails(NIMBUS_GATEWAY_TOKEN)
const NEEDS_DESTINATION =
  'Paste the same fresh wallet as before to continue.'

const owner = new Connection(OWNER_RPC_URL, 'confirmed')
const aliasRpc = new Connection(ALIAS_RPC_URL, 'confirmed')
const gasJournals = { trading: openJournal('shhh-exit-gas'), predictions: openJournal('shhh-exit-gas-predictions') }
const exitJournals = { trading: openJournal('shhh-exit'), predictions: openJournal('shhh-exit-predictions') }

type Balances = { lamports: bigint; usdc: bigint }
type Props = { main: MainWallet; funder: Address | undefined; account: Account; visible: boolean; pool?: Pool | undefined }

export function Exit(props: Props) {
  const exitUrl = EXIT_RPC_URL
  if (!exitUrl) return <ExitUnavailable reason="Set VITE_EXIT_RPC_URL to turn this on." />
  const shared = [OWNER_RPC_URL, ALIAS_RPC_URL].some((url) => sameProvider(url, exitUrl))
  return <ExitFlow {...props} exitRpc={new Connection(exitUrl, 'confirmed')} sharedRpc={shared ? SHARED_EXIT_RPC : undefined} />
}

function ExitUnavailable({ reason }: { reason: string }) {
  return (
    <div className="fund">
      <main>
        <h1>Leave quietly.</h1>
        <p className="warn">{reason}</p>
      </main>
      <Crowd others={0} payments={[]} title="Off" text="Exits through a privacy service are off here." />
    </div>
  )
}

function ExitFlow({ main, funder, account: { name, signer: alias, other }, visible, pool, exitRpc, sharedRpc }: Props & { exitRpc: Connection; sharedRpc: string | undefined }) {
  const [balances, setBalances] = useState<Balances>()
  const [destination, setDestination] = useState('')
  const [checked, setChecked] = useState<Checked>()
  const [checking, setChecking] = useState(false)
  const [refusal, setRefusal] = useState<string>()
  const [amount, setAmount] = useState('')
  const [level, setLevel] = useState<PrivacyLevel>('max')
  const [rail, setRail] = useState<RailId>('privacy-cash')
  const [gasLater, setGasLater] = useState(true)
  const [plan, setPlan] = useState<Plan>()
  const gasTried = useRef(false)
  const checkedWallet = checkedFor(checked, rail)

  const gas = usePlans(gasJournals[name], {
    token: 'SOL',
    owner: { address: main.address, rpc: owner },
    recipient: aliasRpc,
    sharedRpc: SHARED_RPC_REASON,
    to: alias.address,
    sweepExactly: GAS,
    open: (plan) => openRail('privacy-cash', mainRailOwner(main), { connections: { owner, recipient: aliasRpc }, keepOut: [alias.address, other], plan, token: 'SOL' }),
  })
  const inPool = pool?.health && !pool.waitsForMark ? pool.health.free : 0n
  const held = balances && balances.usdc + inPool
  const aliasUsdc = pool?.live?.aliasUsdc

  async function takeOut(amount: bigint) {
    if (!pool?.live) throw new Error("can't read the pool right now")
    await sendSponsored([await withdraw(alias, await poolKeys(), pool.live.phoenix, await ata(alias.address, USDC_MINT), amount)])
  }

  const exit = usePlans(exitJournals[name], {
    token: 'USDC',
    owner: { address: alias.address, rpc: aliasRpc },
    recipient: exitRpc,
    sharedRpc,
    to: checkedWallet,
    prepare: (deposit) => coverFromPool(deposit, async () => (await walletBalances(aliasRpc, alias.address)).usdc, takeOut),
    open: (plan, planRail) =>
      openRail(planRail, aliasRailOwner(alias), { connections: { owner: aliasRpc, recipient: exitRpc }, keepOut: [main.address, other], plan, token: 'USDC' }),
  })

  useEffect(() => refreshEvery(() => walletBalances(aliasRpc, alias.address), BALANCE_REFRESH_MS, setBalances), [alias.address, gas.busy, exit.busy, aliasUsdc])

  const gathering = exit.busy && !exit.plans.some((plan) => plan.next.kind === 'withdraw')
  useEffect(() => pool?.hold(gathering), [gathering])

  async function check() {
    setChecked(undefined)
    setRefusal(undefined)
    const wallet = address(destination.trim())
    const exitKitRpc = createSolanaRpc(exitRpc.rpcEndpoint)
    await assertFreshExit(wallet, main, funder, alias.address, other, () => answerWithin(destinationPayers(exitKitRpc, wallet), EXIT_RPC_WAIT_MS, 'the exit RPC'))
    const accounts = await answerWithin(exitRpc.getMultipleAccountsInfo([new PublicKey(wallet), new PublicKey(await ata(wallet, USDC_MINT))]), EXIT_RPC_WAIT_MS, 'the exit RPC')
    const [walletInfo = null, usdcInfo = null] = accounts.map((info) => info && { owner: address(info.owner.toBase58()), data: info.data })
    const relayerCreates = relayerCreatesAccount(
      rail,
      exit.plans.map((plan) => plan.rail),
    )
    const refused = usdcAccountRefusal(wallet, { wallet: walletInfo, usdc: usdcInfo }, relayerCreates)
    if (refused) throw new Error(refused)
    setChecked({ wallet, rail })
  }

  const gasShort = (rails: readonly (RailId | undefined)[]) =>
    balances !== undefined && exitNeedsGas(balances.lamports, rails) && exit.plans.every((plan) => plan.next.kind === 'finished' || plan.next.kind === 'deposit')
  const needsGas = gasShort([rail, ...exit.plans.filter((plan) => plan.next.kind === 'deposit').map((plan) => plan.rail)])
  const busy = gas.busy || exit.busy
  const empty = gas.ready && exit.ready && held === 0n && (!pool || (pool.live && !pool.waitsForMark)) && gas.plans.length === 0 && exit.plans.length === 0
  // trading withdraws straight from the pool: this form is only for money the pool won't take back
  const full = !pool || cannotMoveIn(pool)
  const gasPreviewable = full && visible && !empty && needsGas && gas.idle && gas.ready && !gas.draft
  const checkable = isAddress(destination.trim()) && !checkedWallet && !refusal

  function previewGas() {
    const deposit = gasDeposit()
    gas.preview('privacy-cash', deposit, (terms) => gasChunks(terms, deposit, gasLater), false)
  }

  function checkWallet() {
    setChecking(true)
    void check()
      .catch((error: unknown) => setRefusal(errorText(error)))
      .finally(() => setChecking(false))
  }

  useEffect(() => {
    if (!gasPreviewable) gasTried.current = false
    if (!gasPreviewable || busy || gasTried.current) return
    gasTried.current = true
    previewGas()
  }, [gasPreviewable, gasLater, busy])

  useEffect(() => {
    if (!checkable || exit.busy || checking) return
    const timer = setTimeout(checkWallet, CHECK_WAIT_MS)
    return () => clearTimeout(timer)
  }, [checkable, destination, rail, exit.busy])

  if (!full && gas.plans.length === 0 && exit.plans.length === 0) return null
  return (
    <div className="fund">
      <main className="steps">
        <p className="hint">
          {!full ? 'Earlier withdrawals through a privacy service.' : name === 'trading' ? 'Sends USDC to a fresh wallet.' : 'Sends USDC to a fresh wallet. Swap CASH first.'}
        </p>
        {full && empty && <p>No USDC in this account yet.</p>}
        {(full ? !empty && (needsGas || gas.plans.length > 0) : gas.plans.length > 0) && (
          <>
            <h2>{`1. Add ${sol(GAS)} for fees`}</h2>
            {full && needsGas && gas.idle && (
              <>
                <p>Your wallet puts 0.03–0.05 SOL into Privacy Cash. {sol(GAS)} reaches your private account. The rest stays there, and this app can't withdraw it.</p>
                <fieldset disabled={busy}>
                  <legend>When it arrives</legend>
                  {GAS_TIMES.map(({ later, label, more }) => (
                    <label key={label} className="choice">
                      <input
                        type="radio"
                        name={`gas-time-${name}`}
                        checked={gasLater === later}
                        onChange={() => {
                          setGasLater(later)
                          gasTried.current = false
                          gas.clearDraft()
                        }}
                      />
                      <strong>{label}</strong>
                      <span className="note">{gasLater === later && gas.draft && `${sol(grossFor(GAS, gas.draft.terms.fee) - GAS)} fee`}</span>
                      <span className="more">{more}</span>
                    </label>
                  ))}
                </fieldset>
                {gas.sharedRpc && <p className="warn">{gas.sharedRpc}</p>}
                {!gas.draft && !busy && gas.status && (
                  <button className="secondary" onClick={previewGas}>
                    Try again
                  </button>
                )}
                {gas.draft && (
                  <>
                    <p className="hint">
                      Stays in Privacy Cash: {sol(gas.draft.deposit - grossFor(GAS, gas.draft.terms.fee))}. Arrives{' '}
                      {gas.draft.chunks[0]!.atMs === 0 ? 'right away' : `after ${Math.round(gas.draft.chunks[0]!.atMs / 60_000)} min`}.
                    </p>
                    <button className="wide" disabled={busy || !gas.ready} onClick={() => gas.start(gas.draft!)}>
                      Deposit {sol(gas.draft.deposit)} from your wallet
                    </button>
                  </>
                )}
              </>
            )}
            <PlanList flow={gas} from="your wallet" to="your private account" keyOwner="your wallet" sweep={false} />
          </>
        )}

        {(full ? !empty : exit.plans.length > 0) && (
          <>
            <h2>{needsGas || gas.plans.length > 0 ? '2. ' : ''}Send to a fresh wallet</h2>
            <label className="box" htmlFor={`exit-wallet-${name}`}>
              <span>Fresh wallet</span>
              <input
                id={`exit-wallet-${name}`}
                autoComplete="off"
                spellCheck={false}
                placeholder="Address that never touched your wallet"
                value={destination}
                disabled={checking || exit.busy}
                onChange={(event) => {
                  setDestination(event.target.value)
                  setChecked(undefined)
                  setRefusal(undefined)
                }}
              />
            </label>
            {checking && <p className="hint">Checking this wallet…</p>}
            {refusal && (
              <p className="error">
                {refusal}{' '}
                <button type="button" className="link" disabled={exit.busy || checking} onClick={checkWallet}>
                  Try again
                </button>
              </p>
            )}
            {checkedWallet && (
              <p>
                Pays <code>{checkedWallet}</code>.
              </p>
            )}
            <PlanList flow={exit} from="your private account" to="the fresh wallet" keyOwner="your private account" needs={checkedWallet ? undefined : NEEDS_DESTINATION} />
            {full && exit.idle && visible && (
              <PlanForm
                name={name}
                flow={exit}
                busy={exit.busy || checking}
                offered={EXIT_RAILS}
                rail={rail}
                onRail={(id) => {
                  setRail(id)
                  setChecked(undefined)
                  setRefusal(undefined)
                }}
                note={(id) =>
                  exitNote(
                    id,
                    exit.plans.map((plan) => plan.rail),
                  )
                }
                amount={amount}
                onAmount={setAmount}
                level={level}
                onLevel={setLevel}
                held={held}
                recipient={exitRpc}
                canStart={Boolean(checkedWallet && balances) && !needsGas && !gas.busy && !pool?.busy}
                poolCost={pool?.live && balances && ((deposit) => poolCost(deposit - balances.usdc, pool.live!.pool))}
                onPlan={setPlan}
              />
            )}
          </>
        )}
        {gas.status && <p className="status">{gas.status}</p>}
        {exit.status && <p className="status">{exit.status}</p>}
      </main>
      {full && <ExitCrowd draft={exit.idle ? plan : undefined} paying={exit.plans.some(exit.isPaying)} held={held} lamports={balances?.lamports} />}
    </div>
  )
}

function ExitCrowd({ draft, paying, held, lamports }: { draft: Plan | undefined; paying: boolean; held: bigint | undefined; lamports: bigint | undefined }) {
  if (paying) return <Crowd others={0} payments={[]} title="On its way" text="Payments are going to the fresh wallet." />
  if (draft) {
    const payments = draft.chunks.map(({ amount, atMs }) => ({ label: usd(amount), at: atMs }))
    return <Crowd others={0} payments={payments} title={usd(draft.chunks.reduce((total, { amount }) => total + amount, 0n))} text="Arriving at the fresh wallet." />
  }
  return (
    <Crowd
      others={0}
      payments={[]}
      title={held === undefined ? '…' : usd(held)}
      text={lamports === undefined ? 'Reading your private account.' : `To withdraw, with ${sol(lamports)} for fees.`}
    />
  )
}
