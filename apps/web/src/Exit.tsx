import { type AliasSigner, grossFor, type PrivacyLevel, usdcAccountRefusal } from '@nameless/core'
import { openJournal, privacyCash, type RailId } from '@nameless/rails'
import { ata, USDC_MINT } from '@nameless/sdk'
import { address, isAddress } from '@solana/kit'
import { Connection, PublicKey } from '@solana/web3.js'
import { useEffect, useState } from 'react'
import { assertFreshExit } from './chain.ts'
import { ALIAS_RPC_URL, EXIT_RPC_URL, KEY_BASE_PATH, NIMBUS_GATEWAY_TOKEN, ORIGIN, OWNER_RPC_URL, sameProvider } from './config.ts'
import { parseAmount, sol, usd } from './format.ts'
import { GAS, gasChunks, gasDeposit } from './gas.ts'
import type { Funder } from './owner.ts'
import { PlanList } from './PlanList.tsx'
import { PlanPreview, planLevel } from './PlanPreview.tsx'
import { answerWithin, type Checked, checkedFor, exitNeedsGas, offeredRails, refreshEvery, relayerCreatesAccount } from './plans.ts'
import { RailPicker } from './RailPicker.tsx'
import { aliasRailOwner, mainRailOwner } from './railOwners.ts'
import { RAILS } from './rails.ts'
import { LEVELS, message, planChunks, spacing, usePlans, walletBalances } from './usePlans.ts'
import type { MainWallet } from './wallet.ts'

const EXIT_RPC_WAIT_MS = 10_000
const BALANCE_REFRESH_MS = 30_000
const SPONSOR = [
  'Our sponsor sees your private account and your IP, never your wallet, and logs neither (IPs held in memory for rate limits only)',
]
const CHECKLISTS: Record<RailId, string[]> = {
  'privacy-cash': [
    'Proof made in this browser: yes',
    "Exit withdrawals use a third RPC host, apart from your wallet's and private account's: yes",
    'The Privacy Cash relayer sees your IP and both sides: a VPN hides your IP from it, but our region rule applies to where you are, not where a VPN exits',
    ...SPONSOR,
  ],
  cloak: [
    'Proof made in this browser: yes, with proving files from storage.googleapis.com that the Cloak SDK checks against pinned hashes; Google sees your IP when they load',
    "Exit withdrawals use a third RPC host, apart from your wallet's and private account's: yes",
    "Private from the public, not from Cloak: your private account registers this plan's viewing key with Cloak and signs every withdrawal request naming the fresh wallet, so Cloak knows the link. Its relay sees your IP and both sides",
    "Cloak's crowd is tiny (about $1,400 USDC in the pool on 2026-12-05): timing and amounts narrow you down much more than on Privacy Cash",
    "Each withdrawal asks Cloak for a screening quote naming your private account and the fresh wallet, so Cloak's screening provider (likely Range, an analytics firm) gets both. The quote goes on-chain with a field we couldn't decode: whether it reveals your private account is unchecked until our first mainnet run",
    ...SPONSOR,
  ],
  nimbus: [
    "Proof made in this browser: yes, with Nimbus's prover served from this site and its proving keys from assets.api-v2.umbraprivacy.com, all checked against hashes pinned in the Nimbus SDK; Umbra's asset host sees your IP when they load",
    "Exit withdrawals use a third RPC host, apart from your wallet's and private account's: yes",
    "Registering is public: your private account's first Nimbus exit registers it with Nimbus, which marks it on-chain as a Nimbus user and ties it to its Nimbus platform wallet for good. One Nimbus account per private account: every Nimbus exit plan shares its balance",
    "Private from the public, not from Nimbus: its context service gets your private account's Nimbus identity and, with each withdrawal, the fresh wallet's USDC account and amount; its three guardian nodes each get a share of every transaction's viewing key; its screener (CipherOwl and OFAC) checks your private account and the fresh wallet; its relayer sees every withdrawal. So Nimbus knows private account → fresh wallet, and its services see your IP",
    "Your private account pays its own Nimbus fees and must hold about 0.003 SOL for its first exit (registration, deposit, rent for its platform wallet's USDC account, and a minimum the Nimbus SDK keeps back). That SOL comes from your wallet through Privacy Cash in the SOL step, which can itself link the two",
    "Nimbus's crowd is small (about $150k to $230k in the pool and some 76 transactions a day in early December 2026): timing and amounts narrow you down more than on Privacy Cash",
    ...SPONSOR,
  ],
  magicblock: [
    "No proof: MagicBlock's API encrypts where the money goes, so this app can't check it, and its enclave (an Intel TDX TEE) decrypts it and schedules the payouts: you trust MagicBlock's API, hardware and operator",
    "Exit arrivals are checked on a third RPC host, apart from your wallet's and private account's: yes",
    "Private from the public, not from MagicBlock: this browser asks MagicBlock's API (payments.magicblock.app) to build the transfer, naming your private account, the fresh wallet and the amount, from your IP, so MagicBlock and its enclave operator know private account → fresh wallet. MagicBlock says it screens with Range (an analytics firm) and blocks regions by IP",
    'Amounts are public: the parts that reach the fresh wallet add up to exactly your exit deposit minus 0.1%, so anyone can match the two by amount. That is why every MagicBlock exit scores red, whatever the level',
    "MagicBlock's crowd is tiny (about $2,750 in its USDC vault and some 20 deposits a day in early December 2026)",
    "Your private account pays MagicBlock's setup charge of 0.00453928 SOL plus the fee again on every MagicBlock exit, and needs at least 0.0055 SOL to start one. The SOL step's 0.01 SOL covers one MagicBlock exit, so expect a SOL step from your wallet through Privacy Cash before each, which can itself link the two",
    ...SPONSOR,
  ],
}
const EXIT_RAILS = offeredRails(NIMBUS_GATEWAY_TOKEN)
const NEEDS_DESTINATION =
  'Check the destination wallet to continue. A MagicBlock plan already told MagicBlock where to pay: check that same wallet, or its arrivals count as missing and the plan ends as unpaid.'

const owner = new Connection(OWNER_RPC_URL, 'confirmed')
const aliasRpc = new Connection(ALIAS_RPC_URL, 'confirmed')
const gasJournal = openJournal('nameless-exit-gas')
const exitJournal = openJournal('nameless-exit')

type Props = { main: MainWallet; funder: Funder; alias: AliasSigner }

export function Exit(props: Props) {
  const exitUrl = EXIT_RPC_URL
  if (!exitUrl) return <ExitUnavailable reason="Set VITE_EXIT_RPC_URL to a third RPC provider to exit through a privacy rail." />
  if ([OWNER_RPC_URL, ALIAS_RPC_URL].some((url) => sameProvider(url, exitUrl))) {
    return <ExitUnavailable reason="VITE_EXIT_RPC_URL must use a different provider than your wallet's and your private account's RPC." />
  }
  return <ExitFlow {...props} exitRpc={new Connection(exitUrl, 'confirmed')} />
}

function ExitUnavailable({ reason }: { reason: string }) {
  return (
    <section>
      <h2>
        <span className="step">4</span>Exit through a privacy rail
      </h2>
      <p className="warn">{reason}</p>
    </section>
  )
}

function ExitFlow({ main, funder, alias, exitRpc }: Props & { exitRpc: Connection }) {
  const [balances, setBalances] = useState<{ lamports: bigint; usdc: bigint }>()
  const [destination, setDestination] = useState('')
  const [checked, setChecked] = useState<Checked>()
  const [checking, setChecking] = useState(false)
  const [refusal, setRefusal] = useState<string>()
  const [amount, setAmount] = useState('')
  const [level, setLevel] = useState<PrivacyLevel>('balanced')
  const [rail, setRail] = useState<RailId>('privacy-cash')
  const [gasLater, setGasLater] = useState(true)
  const checkedWallet = checkedFor(checked, rail)

  const gas = usePlans(gasJournal, {
    token: 'SOL',
    owner: { address: main.address, rpc: owner },
    recipient: aliasRpc,
    to: alias.address,
    open: (plan) =>
      privacyCash.open(mainRailOwner(main), {
        connections: { owner, recipient: aliasRpc },
        keyBasePath: KEY_BASE_PATH,
        keepOut: [alias.address],
        origin: ORIGIN,
        plan,
        token: 'SOL',
      }),
  })
  const exit = usePlans(exitJournal, {
    token: 'USDC',
    owner: { address: alias.address, rpc: aliasRpc },
    recipient: exitRpc,
    to: checkedWallet,
    open: (plan, planRail) =>
      RAILS[planRail].open(aliasRailOwner(alias), {
        connections: { owner: aliasRpc, recipient: exitRpc },
        keyBasePath: KEY_BASE_PATH,
        keepOut: [main.address],
        origin: ORIGIN,
        plan,
        token: 'USDC',
      }),
  })

  useEffect(() => refreshEvery(() => walletBalances(aliasRpc, alias.address), BALANCE_REFRESH_MS, setBalances), [alias.address, gas.busy, exit.busy])

  async function check() {
    setChecked(undefined)
    setRefusal(undefined)
    const wallet = address(destination.trim())
    await assertFreshExit(wallet, main, funder, alias.address)
    const accounts = await answerWithin(
      exitRpc.getMultipleAccountsInfo([new PublicKey(wallet), new PublicKey(await ata(wallet, USDC_MINT))]),
      EXIT_RPC_WAIT_MS,
      'the exit RPC',
    )
    const [walletInfo = null, usdcInfo = null] = accounts.map((info) => info && { owner: address(info.owner.toBase58()), data: info.data })
    const relayerCreates = relayerCreatesAccount(rail, exit.plans.map((plan) => plan.rail))
    const refused = usdcAccountRefusal(wallet, { wallet: walletInfo, usdc: usdcInfo }, relayerCreates)
    if (refused) throw new Error(refused)
    setChecked({ wallet, rail })
  }

  const gasShort = (rails: readonly (RailId | undefined)[]) =>
    balances !== undefined &&
    exitNeedsGas(balances.lamports, rails) &&
    exit.plans.every((plan) => plan.next.kind === 'finished' || plan.next.kind === 'deposit')
  const needsGas = gasShort([rail, ...exit.plans.filter((plan) => plan.next.kind === 'deposit').map((plan) => plan.rail)])
  const deposit = parseAmount(amount, 6)
  const busy = gas.busy || exit.busy

  return (
    <section>
      <h2>
        <span className="step">4</span>Exit through a privacy rail
      </h2>
      <p>
        Your private account deposits USDC into a privacy rail ({EXIT_RAILS.map((id) => RAILS[id].name).join(', ')}), then it
        pays round amounts to a fresh wallet: no direct on-chain link; amounts and timing can still narrow it, especially with Fast.
        Withdraw from the pool to your private account first.
      </p>
      <ul className="facts">
        <li>That deposit from your private account is public.</li>
        <li>The SOL for its fee always comes through Privacy Cash.</li>
        <li>Cloak does not create the fresh wallet's USDC account, so it needs one already, and Cloak itself learns the link.</li>
        {EXIT_RAILS.includes('nimbus') && (
          <li>Nimbus registers your private account on its first Nimbus exit, a public transaction, and Nimbus itself learns the link.</li>
        )}
        <li>
          MagicBlock pays the fresh wallet equal round parts that add up to your deposit minus 0.1%, so amounts link the two in
          public, MagicBlock itself learns the link, and every MagicBlock exit charges your private account 0.00453928 SOL.
        </li>
      </ul>
      {balances && (
        <p>
          Private account wallet: {usd(balances.usdc)} USDC, {sol(balances.lamports)}.
        </p>
      )}

      {(needsGas || gas.plans.length > 0) && (
        <>
          <h3>SOL for the deposit fee</h3>
          {needsGas && gas.idle && (
            <>
              <p>
                The rails make the depositor pay its own fee, so your private account needs a little SOL. Your wallet
                deposits 0.03 to 0.05 SOL into Privacy Cash and {sol(GAS)} arrives at your private account; the rest stays in
                Privacy Cash under this plan.
              </p>
              <p className="warn">
                This step can itself link your wallet to your private account: both transfers are public, and every nameless
                exit receives exactly {sol(GAS)}. Privacy Cash's relayer sees both your wallet and your private account in
                this step, whatever the wait. Privacy score: not measured, since we only track Privacy Cash's USDC
                deposits. Right away is red: anyone can match the two by timing. A 30 to 90 minute wait makes the match
                weaker, not safe.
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
                    {sol(gas.draft.deposit - grossFor(GAS, gas.draft.terms.fee))}, never sent to your private account so its
                    total doesn't match your deposit. Arrives{' '}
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
          <h3>Exit</h3>
          {'error' in funder && (
            <p className="warn">
              Exit is off: we couldn't look up who funded your main wallet ({funder.error}). Reload and reconnect to retry.
            </p>
          )}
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
              notes={(id) => (relayerCreatesAccount(id, []) ? "Creates the fresh wallet's USDC account" : 'Fresh wallet needs a USDC account')}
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
              disabled={busy || checking || 'error' in funder || !isAddress(destination.trim())}
              onClick={() => {
                setChecking(true)
                void check()
                  .catch((error: unknown) => setRefusal(message(error)))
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
            <>
              <div className="field">
                <input
                  placeholder="USDC to deposit"
                  value={amount}
                  disabled={busy}
                  onChange={(event) => {
                    setAmount(event.target.value)
                    exit.clearDraft()
                  }}
                />
                <div className="row">
                  {LEVELS.map((option) => (
                    <button
                      key={option.level}
                      className={option.level === level ? 'selected' : ''}
                      disabled={busy}
                      onClick={() => {
                        setLevel(option.level)
                        exit.clearDraft()
                      }}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>
              <p className="hint">{spacing(rail, level)}</p>
              {!exit.draft && (
                <button
                  disabled={busy || !exit.ready || !checkedWallet || !deposit || !balances || deposit > balances.usdc}
                  onClick={() => exit.preview(rail, deposit!, (terms) => planChunks(rail, deposit!, level, terms))}
                >
                  Preview fees and timing
                </button>
              )}
              {exit.draft && (
                <>
                  <PlanPreview plan={exit.draft} checklist={CHECKLISTS[exit.draft.rail]} />
                  <button disabled={busy || !exit.ready || !checkedWallet} onClick={() => exit.start(exit.draft!)}>
                    Deposit {usd(exit.draft.deposit)} from your private account into {RAILS[exit.draft.rail].name} and start
                  </button>
                </>
              )}
            </>
          )}
        </>
      )}
      {gas.status && <p className="status">{gas.status}</p>}
      {exit.status && <p className="status">{exit.status}</p>}
    </section>
  )
}
