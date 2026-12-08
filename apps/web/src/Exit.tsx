import { type PrivacyLevel, sameProvider, usdcAccountRefusal } from '@shhh/core'
import { openJournal, type RailId } from '@shhh/rails'
import { ata, buyGas, GAS_PRICE, USDC_MINT } from '@shhh/sdk'
import { type Address, address, createSolanaRpc, isAddress } from '@solana/kit'
import { Connection, PublicKey } from '@solana/web3.js'
import { useEffect, useState } from 'react'
import type { Account } from './accounts.ts'
import { assertFreshExit, sendSponsored, sponsorSigner } from './chain.ts'
import { ALIAS_RPC_URL, EXIT_RPC_URL, NIMBUS_GATEWAY_TOKEN, OWNER_RPC_URL, SHARED_RPC_REASON } from './config.ts'
import { Crowd } from './Crowd.tsx'
import { cover, type Source } from './cover.ts'
import { errorText, usd } from './format.ts'
import { GAS } from './gas.ts'
import { destinationPayers } from './owner.ts'
import { PlanList } from './PlanList.tsx'
import { PlanForm } from './PlanForm.tsx'
import { answerWithin, type Checked, checkedFor, exitNeedsGas, offeredRails, refreshEvery, relayerCreatesAccount } from './plans.ts'
import type { Plan } from './quote.ts'
import { exitNote, SHARED_EXIT_RPC } from './railCopy.ts'
import { aliasRailOwner, mainRailOwner } from './railOwners.ts'
import { openRail } from './rails.ts'
import { usePlans, walletBalances } from './usePlans.ts'
import type { MainWallet } from './wallet.ts'

const EXIT_RPC_WAIT_MS = 10_000
const BALANCE_REFRESH_MS = 30_000
const CHECK_WAIT_MS = 400
const EXIT_RAILS = offeredRails(NIMBUS_GATEWAY_TOKEN)
const NEEDS_DESTINATION =
  'Paste the same wallet as before to continue.'

const owner = new Connection(OWNER_RPC_URL, 'confirmed')
const aliasRpc = new Connection(ALIAS_RPC_URL, 'confirmed')
const gasJournals = { trading: openJournal('shhh-exit-gas'), predictions: openJournal('shhh-exit-gas-predictions') }
const exitJournals = { trading: openJournal('shhh-exit'), predictions: openJournal('shhh-exit-predictions') }

type Balances = { lamports: bigint; usdc: bigint }
type Props = { main: MainWallet; funder: Address | undefined; account: Account; visible: boolean; source: Source | undefined }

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

function ExitFlow({ main, funder, account: { name, signer: alias, other }, visible, source, exitRpc, sharedRpc }: Props & { exitRpc: Connection; sharedRpc: string | undefined }) {
  const [balances, setBalances] = useState<Balances>()
  const [destination, setDestination] = useState('')
  const [checked, setChecked] = useState<Checked>()
  const [checking, setChecking] = useState(false)
  const [refusal, setRefusal] = useState<string>()
  const [amount, setAmount] = useState('')
  const [level, setLevel] = useState<PrivacyLevel>('max')
  const [rail, setRail] = useState<RailId>('privacy-cash')
  const [plan, setPlan] = useState<Plan>()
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
  const read = () => walletBalances(aliasRpc, alias.address)

  async function prepare(deposit: bigint, planRail: RailId, say: (status: string) => void) {
    const short = exitNeedsGas((await read()).lamports, [planRail])
    await cover(deposit + (short ? GAS_PRICE : 0n), async () => (await read()).usdc, (amount) => {
      say('Gathering your USDC…')
      return source!.takeOut(amount)
    })
    if (!short) return
    say('Getting SOL for the network fee…')
    await cover(1n, async () => (exitNeedsGas((await read()).lamports, [planRail]) ? 0n : 1n), async () => sendSponsored(await buyGas(alias, (await sponsorSigner()).address)))
  }

  const exit = usePlans(exitJournals[name], {
    token: 'USDC',
    owner: { address: alias.address, rpc: aliasRpc },
    recipient: exitRpc,
    sharedRpc,
    to: checkedWallet,
    prepare,
    paysOutAll: true,
    open: (plan, planRail) =>
      openRail(planRail, aliasRailOwner(alias), { connections: { owner: aliasRpc, recipient: exitRpc }, keepOut: [main.address, other], plan, token: 'USDC' }),
  })

  useEffect(() => refreshEvery(() => walletBalances(aliasRpc, alias.address), BALANCE_REFRESH_MS, setBalances), [alias.address, gas.busy, exit.busy, source?.free])

  const gathering = exit.busy && !exit.plans.some((plan) => plan.next.kind === 'withdraw')
  useEffect(() => source?.hold?.(gathering), [gathering])

  async function check() {
    setChecked(undefined)
    setRefusal(undefined)
    const wallet = address(destination.trim())
    const exitKitRpc = createSolanaRpc(exitRpc.rpcEndpoint)
    // a rail hides who pays, so the main wallet may be paid through one; straight from the pool it stays refused
    if (wallet !== main.address) await assertFreshExit(wallet, main, funder, alias.address, other, () => answerWithin(destinationPayers(exitKitRpc, wallet), EXIT_RPC_WAIT_MS, 'the exit RPC'))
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

  const needsGas = balances !== undefined && exitNeedsGas(balances.lamports, [rail])
  const held = balances && source && balances.usdc + source.free
  const spendable = held === undefined ? undefined : needsGas ? (held > GAS_PRICE ? held - GAS_PRICE : 0n) : held
  const extras = (deposit: bigint) => {
    const missing = deposit + (needsGas ? GAS_PRICE : 0n) - (balances?.usdc ?? 0n)
    return [...(source && missing > 0n ? [{ label: source.label, cost: source.cost(missing) }] : []), ...(needsGas ? [{ label: 'SOL for network fees', cost: GAS_PRICE }] : [])]
  }
  const checkable = isAddress(destination.trim()) && !checkedWallet && !refusal

  function checkWallet() {
    setChecking(true)
    void check()
      .catch((error: unknown) => setRefusal(errorText(error)))
      .finally(() => setChecking(false))
  }

  useEffect(() => {
    if (!checkable || exit.busy || checking) return
    const timer = setTimeout(checkWallet, CHECK_WAIT_MS)
    return () => clearTimeout(timer)
  }, [checkable, destination, rail, exit.busy])

  return (
    <div className="fund">
      <main className="steps">
        {gas.plans.length > 0 && <PlanList flow={gas} from="your wallet" to="your private account" keyOwner="your wallet" sweep={false} />}
        <label className="box" htmlFor={`exit-wallet-${name}`}>
          <span>Send to</span>
          <input
            id={`exit-wallet-${name}`}
            autoComplete="off"
            spellCheck={false}
            placeholder="Wallet address"
            value={destination}
            disabled={checking || exit.busy}
            onChange={(event) => {
              setDestination(event.target.value)
              setChecked(undefined)
              setRefusal(undefined)
            }}
          />
        </label>
        {checkedWallet === main.address && <p className="hint">This is your main wallet: the matching amount can link it to this account.</p>}
        {checking && <p className="hint">Checking this wallet…</p>}
        {refusal && (
          <p className="error">
            {refusal}{' '}
            <button type="button" className="link" disabled={exit.busy || checking} onClick={checkWallet}>
              Try again
            </button>
          </p>
        )}
        <PlanList flow={exit} from="your private account" to="your wallet address" keyOwner="your private account" needs={checkedWallet ? undefined : NEEDS_DESTINATION} />
        {exit.idle && visible && (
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
            held={spendable}
            recipient={exitRpc}
            canStart={Boolean(checkedWallet && balances && source) && !gas.busy && !source?.busy}
            extras={extras}
            onPlan={setPlan}
          />
        )}
        {gas.status && <p className="status">{gas.status}</p>}
        {exit.status && <p className="status">{exit.status}</p>}
      </main>
      <ExitCrowd draft={exit.idle ? plan : undefined} paying={exit.plans.some(exit.isPaying)} held={spendable} />
    </div>
  )
}

function ExitCrowd({ draft, paying, held }: { draft: Plan | undefined; paying: boolean; held: bigint | undefined }) {
  if (paying) return <Crowd others={0} payments={[]} title="On its way" text="Payments are going out." />
  if (draft) {
    const payments = draft.chunks.map(({ amount, atMs }) => ({ label: usd(amount), at: atMs }))
    return <Crowd others={0} payments={payments} title={usd(draft.chunks.reduce((total, { amount }) => total + amount, 0n))} text="Arriving at that wallet." />
  }
  return (
    <Crowd
      others={0}
      payments={[]}
      title={held === undefined ? '…' : usd(held)}
      text={held === undefined ? 'Reading your private account.' : 'Ready to withdraw.'}
    />
  )
}
