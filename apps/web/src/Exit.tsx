import { grossFor, type PrivacyLevel, sameProvider, usdcAccountRefusal } from '@shhh/core'
import { openJournal, type RailId } from '@shhh/rails'
import { ata, USDC_MINT } from '@shhh/sdk'
import { type Address, address, createSolanaRpc, isAddress } from '@solana/kit'
import { Connection, PublicKey } from '@solana/web3.js'
import { useEffect, useState } from 'react'
import type { Account } from './accounts.ts'
import { assertFreshExit } from './chain.ts'
import { ALIAS_RPC_URL, EXIT_RPC_URL, NIMBUS_GATEWAY_TOKEN, OWNER_RPC_URL, SHARED_RPC_PROVIDER } from './config.ts'
import { Crowd } from './Crowd.tsx'
import { errorText, sol, usd } from './format.ts'
import { GAS, gasChunks, gasDeposit } from './gas.ts'
import { destinationPayers } from './owner.ts'
import { PlanList } from './PlanList.tsx'
import { PlanForm } from './PlanForm.tsx'
import { planLevel } from './PlanPreview.tsx'
import { answerWithin, type Checked, checkedFor, exitNeedsGas, offeredRails, refreshEvery, relayerCreatesAccount } from './plans.ts'
import type { Plan } from './quote.ts'
import { EXIT_CHECKLISTS, exitNote, SHARED_RPC } from './railCopy.ts'
import { RailPicker } from './RailPicker.tsx'
import { aliasRailOwner, mainRailOwner } from './railOwners.ts'
import { openRail, RAILS } from './rails.ts'
import { usePlans, walletBalances } from './usePlans.ts'
import type { MainWallet } from './wallet.ts'

const EXIT_RPC_WAIT_MS = 10_000
const BALANCE_REFRESH_MS = 30_000
const EXIT_RAILS = offeredRails(NIMBUS_GATEWAY_TOKEN)
const NEEDS_DESTINATION =
  'Check the destination wallet to continue. A MagicBlock plan already told MagicBlock where to pay: check that same wallet, or its arrivals count as missing and the plan ends as unpaid.'

const owner = new Connection(OWNER_RPC_URL, 'confirmed')
const aliasRpc = new Connection(ALIAS_RPC_URL, 'confirmed')
const GAS_SHARED_RPC = SHARED_RPC_PROVIDER ? SHARED_RPC.fund : undefined
const gasJournals = { trading: openJournal('shhh-exit-gas'), predictions: openJournal('shhh-exit-gas-predictions') }
const exitJournals = { trading: openJournal('shhh-exit'), predictions: openJournal('shhh-exit-predictions') }

type Balances = { lamports: bigint; usdc: bigint }
type Props = { main: MainWallet; funder: Address | undefined; account: Account }

export function Exit(props: Props) {
  const exitUrl = EXIT_RPC_URL
  if (!exitUrl) return <ExitUnavailable reason="Set VITE_EXIT_RPC_URL to exit through a privacy rail." />
  const shared = [OWNER_RPC_URL, ALIAS_RPC_URL].some((url) => sameProvider(url, exitUrl))
  return <ExitFlow {...props} exitRpc={new Connection(exitUrl, 'confirmed')} sharedRpc={shared ? SHARED_RPC.exit : undefined} />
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

function ExitFlow({ main, funder, account: { name, signer: alias, other }, exitRpc, sharedRpc }: Props & { exitRpc: Connection; sharedRpc: string | undefined }) {
  const [balances, setBalances] = useState<Balances>()
  const [destination, setDestination] = useState('')
  const [checked, setChecked] = useState<Checked>()
  const [checking, setChecking] = useState(false)
  const [refusal, setRefusal] = useState<string>()
  const [amount, setAmount] = useState('')
  const [level, setLevel] = useState<PrivacyLevel>('max')
  const [rail, setRail] = useState<RailId>('privacy-cash')
  const [gasLater, setGasLater] = useState(true)
  const checkedWallet = checkedFor(checked, rail)

  const gas = usePlans(gasJournals[name], {
    token: 'SOL',
    owner: { address: main.address, rpc: owner },
    recipient: aliasRpc,
    sharedRpc: GAS_SHARED_RPC,
    to: alias.address,
    paysOneAccount: true,
    open: (plan) => openRail('privacy-cash', mainRailOwner(main), { connections: { owner, recipient: aliasRpc }, keepOut: [alias.address, other], plan, token: 'SOL' }),
  })
  const exit = usePlans(exitJournals[name], {
    token: 'USDC',
    owner: { address: alias.address, rpc: aliasRpc },
    recipient: exitRpc,
    sharedRpc,
    to: checkedWallet,
    open: (plan, planRail) =>
      openRail(planRail, aliasRailOwner(alias), { connections: { owner: aliasRpc, recipient: exitRpc }, keepOut: [main.address, other], plan, token: 'USDC' }),
  })

  useEffect(() => refreshEvery(() => walletBalances(aliasRpc, alias.address), BALANCE_REFRESH_MS, setBalances), [alias.address, gas.busy, exit.busy])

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

  return (
    <div className="fund">
      <main className="steps">
        <h1>Leave quietly.</h1>
        <p>
          Your USDC goes into a privacy service, which pays it out to a fresh wallet.{' '}
          {name === 'trading' ? 'Withdraw from the pool to your private account first.' : 'Sell your bets or turn your winnings into USDC first.'}
        </p>
        <details>
          <summary>What stays visible</summary>
          <p>
            Your private account deposits USDC into a privacy rail ({EXIT_RAILS.map((id) => RAILS[id].name).join(', ')}), then it pays round amounts to a fresh wallet: no direct
            on-chain link we know of (Cloak's withdrawals carry a screening-quote field we haven't decoded); amounts and timing can still narrow it, especially with Quickly.
          </p>
          <ul className="facts">
            <li>That deposit from your private account is public.</li>
            <li>The SOL for its fee always comes through Privacy Cash.</li>
            <li>Cloak does not create the fresh wallet's USDC account, so it needs one already, and Cloak itself learns the link.</li>
            {EXIT_RAILS.includes('nimbus') && <li>Nimbus registers your private account on its first Nimbus exit, a public transaction, and Nimbus itself learns the link.</li>}
            <li>
              MagicBlock pays the fresh wallet equal round parts that add up to your deposit minus 0.1%, so amounts link the two in public, MagicBlock itself learns the link, and
              every MagicBlock exit charges your private account 0.00453928 SOL.
            </li>
          </ul>
        </details>
        {(needsGas || gas.plans.length > 0) && (
          <>
            <h2>First, a little SOL.</h2>
            {needsGas && gas.idle && (
              <>
                <p>
                  The rails make the depositor pay its own fee, so your private account needs a little SOL. Your wallet deposits 0.03 to 0.05 SOL into Privacy Cash and {sol(GAS)}{' '}
                  arrives at your private account; the rest stays in Privacy Cash under this plan.
                </p>
                <p className="warn">
                  This step can itself link your wallet to your private account: both transfers are public, and every shhh exit receives exactly {sol(GAS)}. Privacy Cash's relayer
                  sees both your wallet and your private account in this step, whatever the wait.{' '}
                  {GAS_SHARED_RPC
                    ? `Privacy score: red. ${GAS_SHARED_RPC}`
                    : "Privacy score: not measured, since we only track Privacy Cash's USDC deposits. Right away is red: anyone can match the two by timing. A 30 to 90 minute wait makes the match weaker, not safe."}
                </p>
                <div className="row">
                  <button
                    className={gasLater ? '' : 'selected'}
                    disabled={busy}
                    onClick={() => {
                      setGasLater(false)
                      gas.clearDraft()
                    }}
                  >
                    Right away
                  </button>
                  <button
                    className={gasLater ? 'selected' : ''}
                    disabled={busy}
                    onClick={() => {
                      setGasLater(true)
                      gas.clearDraft()
                    }}
                  >
                    After 30 to 90 minutes, keep this tab open
                  </button>
                </div>
                {!gas.draft && (
                  <button
                    disabled={busy || !gas.ready}
                    onClick={() => {
                      const deposit = gasDeposit()
                      gas.preview('privacy-cash', deposit, (terms) => gasChunks(terms, deposit, gasLater), false)
                    }}
                  >
                    Preview the SOL fee
                  </button>
                )}
                {gas.draft && (
                  <>
                    <p>
                      Rail fee: {sol(grossFor(GAS, gas.draft.terms.fee) - GAS)}. Stays in Privacy Cash under this plan:{' '}
                      {sol(gas.draft.deposit - grossFor(GAS, gas.draft.terms.fee))}, never sent to your private account so its total doesn't match your deposit. Arrives{' '}
                      {gas.draft.chunks[0]!.atMs === 0
                        ? "right away, which also lets the private account's RPC see it check for the SOL seconds after your deposit"
                        : `after ${Math.round(gas.draft.chunks[0]!.atMs / 60_000)} min`}
                      .
                    </p>
                    <button disabled={busy || !gas.ready} onClick={() => gas.start(gas.draft!)}>
                      Deposit {sol(gas.draft.deposit)} from your wallet and start
                    </button>
                  </>
                )}
              </>
            )}
            <PlanList flow={gas} from="your wallet" to="your private account" keyOwner="your wallet" sweep={false} />
          </>
        )}

        {(!gasShort([]) || exit.plans.length > 0) && (
          <>
            <h2>Then, a fresh wallet.</h2>
            {exit.idle && (
              <RailPicker
                offered={EXIT_RAILS}
                picked={rail}
                disabled={busy}
                onPick={(id) => {
                  setRail(id)
                  setChecked(undefined)
                  setRefusal(undefined)
                  exit.clearDraft()
                }}
                notes={(id) =>
                  exitNote(
                    id,
                    exit.plans.map((plan) => plan.rail),
                  )
                }
                score={exit.draft && { rail: exit.draft.rail, level: planLevel(exit.draft) }}
              />
            )}
            <div className="field">
              <input
                className="wide"
                placeholder="fresh wallet address"
                value={destination}
                disabled={checking}
                onChange={(event) => {
                  setDestination(event.target.value)
                  setChecked(undefined)
                  setRefusal(undefined)
                }}
              />
              <button
                disabled={busy || checking || !isAddress(destination.trim())}
                onClick={() => {
                  setChecking(true)
                  void check()
                    .catch((error: unknown) => setRefusal(errorText(error)))
                    .finally(() => setChecking(false))
                }}
              >
                {checking ? 'Checking…' : 'Check this wallet'}
              </button>
            </div>
            {refusal && <p className="error">{refusal}</p>}
            {checkedWallet && (
              <p>
                Withdrawals go to <code>{checkedWallet}</code>.
              </p>
            )}
            <PlanList flow={exit} from="your private account" to="the fresh wallet" keyOwner="your private account" needs={checkedWallet ? undefined : NEEDS_DESTINATION} />
            {!needsGas && exit.idle && (
              <PlanForm
                flow={exit}
                busy={busy}
                rail={rail}
                amount={amount}
                onAmount={setAmount}
                level={level}
                onLevel={setLevel}
                checklists={EXIT_CHECKLISTS}
                from="your private account"
                canPreview={(deposit) => Boolean(checkedWallet && balances && deposit <= balances.usdc)}
                canStart={Boolean(checkedWallet)}
              />
            )}
          </>
        )}
        {gas.status && <p className="status">{gas.status}</p>}
        {exit.status && <p className="status">{exit.status}</p>}
      </main>
      <ExitCrowd draft={exit.draft} paying={exit.plans.some((plan) => plan.next.kind === 'withdraw')} balances={balances} />
    </div>
  )
}

function ExitCrowd({ draft, paying, balances }: { draft: Plan | undefined; paying: boolean; balances: Balances | undefined }) {
  if (paying) return <Crowd others={0} payments={[]} title="On its way" text="Each payment reaches the fresh wallet on its own time." />
  if (draft) {
    const payments = draft.chunks.map(({ amount, atMs }) => ({ label: usd(amount), at: atMs }))
    return <Crowd others={0} payments={payments} title={usd(draft.chunks.reduce((total, { amount }) => total + amount, 0n))} text="Arriving at the fresh wallet." />
  }
  return (
    <Crowd
      others={0}
      payments={[]}
      title={balances ? usd(balances.usdc) : '…'}
      text={balances ? `In your private account, with ${sol(balances.lamports)} for fees.` : 'Reading your private account.'}
    />
  )
}
