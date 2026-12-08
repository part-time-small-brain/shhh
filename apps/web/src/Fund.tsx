import type { PrivacyLevel } from '@shhh/core'
import { openJournal, type RailId } from '@shhh/rails'
import { ata, createAta, lockCloseAuthority, openUser, poolKeys, setupFee, USDC_MINT } from '@shhh/sdk'
import type { Address } from '@solana/kit'
import { Connection, PublicKey } from '@solana/web3.js'
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import type { Account, AccountName } from './accounts.ts'
import { amountProblem, typedAmount } from './AmountInput.tsx'
import { runningSponsor, sendSponsored, sponsorSigner } from './chain.ts'
import { ALIAS_RPC_URL, NIMBUS_GATEWAY_TOKEN, OWNER_RPC_URL, SHARED_RPC_REASON } from './config.ts'
import { dollarsText, errorText, parseAmount, usd, usdUp } from './format.ts'
import { FundCosts, feeOf, FundCrowd, FundReview, type Landing, totals } from './FundReview.tsx'
import { PlanList } from './PlanList.tsx'
import { FUND_LEVELS, fundingRefusal, offeredRails, ONE_BALANCE_PER_WALLET, refreshEvery, usdcAccountSetup } from './plans.ts'
import { fundingPlan, type Plan, type Quote, readQuote } from './quote.ts'
import { LEVELS, spacing } from './railCopy.ts'
import { mainRailOwner } from './railOwners.ts'
import { RailChoice } from './RailChoice.tsx'
import { openRail, RAILS } from './rails.ts'
import { StepTitle } from './StepTitle.tsx'
import { usePlans, walletBalances } from './usePlans.ts'
import type { Pool } from './usePool.ts'
import { setUpPredictions } from './world.ts'
import type { MainWallet } from './wallet.ts'

const QUOTE_RETRY_MS = 20_000
const QUOTE_AGE_MS = 10 * 60_000
const EXAMPLE = 50_000_000n
const BALANCE_REFRESH_MS = 30_000
const owner = new Connection(OWNER_RPC_URL, 'confirmed')
const recipient = new Connection(ALIAS_RPC_URL, 'confirmed')
const journals = { trading: openJournal('shhh-funding'), predictions: openJournal('shhh-funding-predictions') }

const knownUsdcAccounts = new Set<Address>()

async function hasUsdcAccount(alias: Address): Promise<boolean> {
  if (!knownUsdcAccounts.has(alias) && (await recipient.getAccountInfo(new PublicKey(await ata(alias, USDC_MINT))))) knownUsdcAccounts.add(alias)
  return knownUsdcAccounts.has(alias)
}

const openSession = async (main: MainWallet, { signer, other }: Account, plan: string, rail: RailId) => {
  const refused = await fundingRefusal(rail, () => hasUsdcAccount(signer.address))
  if (refused) throw new Error(refused)
  return openRail(rail, mainRailOwner(main), { connections: { owner, recipient }, keepOut: [signer.address, other], plan, token: 'USDC' })
}

async function sponsorUsdcAccount({ name, signer: alias }: Account) {
  if (name === 'predictions') {
    const payer = await runningSponsor('/predictions/sponsor')
    if (!payer) throw new Error('predictions are off')
    return setUpPredictions(alias, payer)
  }
  const sponsor = await sponsorSigner()
  await sendSponsored([
    await openUser(alias, sponsor),
    await createAta(sponsor, alias.address, USDC_MINT),
    lockCloseAuthority(alias, await ata(alias.address, USDC_MINT), (await poolKeys()).pool),
  ])
}

type Props = {
  main: MainWallet
  account: Account
  visible: boolean
  locked?: ReactNode
  closed?: string | undefined
  room?: bigint | undefined
  pool?: Pool | undefined
  onOpenPlan: (account: AccountName, open: boolean) => void
}

function landingOf(pool: Pool | undefined): Landing | undefined {
  const live = pool?.live
  if (!live) return undefined
  const sol = live.pool.markets.find((market) => market.symbol === 'SOL')
  const data = sol && live.markets.get(sol.index)
  return { pool: live.pool, setup: data ? setupFee(live.pool, live.user ?? null, data, live.usdcLockedToPool, live.lamportsPerByte) : 0n }
}

export function Fund({ main, account, visible, locked, closed, room, pool, onOpenPlan }: Props) {
  const alias = account.signer.address
  const forPredictions = account.name === 'predictions'
  const [amount, setAmount] = useState('')
  const [rail, setRail] = useState<RailId>('privacy-cash')
  const [picked, setSpeed] = useState<PrivacyLevel>('max')
  const [choosingRail, setChoosingRail] = useState(false)
  const [review, setReview] = useState<Plan>()
  const [quote, setQuote] = useState<Quote>()
  const [quoteError, setQuoteError] = useState<string>()
  const known = useRef(new Map<RailId, { quote: Quote; at: number }>())
  const [quoteRound, setQuoteRound] = useState(0)
  const [held, setHeld] = useState<bigint>()
  const [setup, setSetup] = useState<'ready' | 'sponsor'>()
  const [settingUp, setSettingUp] = useState(false)
  const [setupError, setSetupError] = useState<string>()
  const funding = usePlans(journals[account.name], {
    token: 'USDC',
    owner: { address: main.address, rpc: owner },
    recipient,
    sharedRpc: SHARED_RPC_REASON,
    to: alias,
    open: (plan, planRail) => openSession(main, account, plan, planRail),
  })
  const { busy, idle, ready, status } = funding
  const keep = (read: Quote) => read.crowd && known.current.set(read.rail, { quote: read, at: Date.now() })
  const planned = useRef(new Map<string, { plan: Plan; at: number }>())
  const requote = () => {
    planned.current.clear()
    setQuoteRound((round) => round + 1)
  }

  // payment sizes are random: every place that shows a plan must show the same one
  function planOnce(from: Quote, amountIn: bigint, level: PrivacyLevel): Plan | string {
    const key = `${from.rail}:${amountIn}:${level}`
    const last = planned.current.get(key)
    if (last && Date.now() - last.at < QUOTE_AGE_MS) return last.plan
    const plan = fundingPlan(from, amountIn, level)
    if (typeof plan === 'object' && plan.bits) planned.current.set(key, { plan, at: Date.now() })
    return plan
  }

  useEffect(
    () => (visible && !busy ? refreshEvery(() => walletBalances(owner, main.address), BALANCE_REFRESH_MS, (read) => setHeld(read?.usdc)) : undefined),
    [visible, busy, main.address],
  )

  useEffect(() => onOpenPlan(account.name, !idle), [account.name, idle, onOpenPlan])

  useEffect(() => {
    if (!visible || locked) return
    let live = true
    let again: ReturnType<typeof setTimeout> | undefined
    setReview(undefined)
    const last = known.current.get(rail)
    setQuote(last && Date.now() - last.at < QUOTE_AGE_MS ? last.quote : undefined)
    setSetup(undefined)
    setQuoteError(undefined)
    Promise.all([readQuote(rail, recipient, 'USDC'), usdcAccountSetup(rail, () => hasUsdcAccount(alias))]).then(
      ([nextQuote, nextSetup]) => {
        if (!live) return
        keep(nextQuote)
        setQuote(nextQuote)
        setSetup(nextSetup)
        again = setTimeout(requote, QUOTE_AGE_MS)
      },
      (error: unknown) => {
        if (!live) return
        setQuoteError(errorText(error))
        again = setTimeout(requote, QUOTE_RETRY_MS)
      },
    )
    return () => {
      live = false
      clearTimeout(again)
    }
  }, [rail, alias, quoteRound, visible, Boolean(locked)])

  const deposit = parseAmount(amount, 6)
  const speeds = LEVELS.filter((option) => FUND_LEVELS[rail].includes(option.level))
  const speed = speeds.some((option) => option.level === picked) ? picked : 'fast'
  const plans = useMemo(
    () => new Map(quote && deposit ? FUND_LEVELS[quote.rail].map((option) => [option, planOnce(quote, deposit, option)] as const) : []),
    [quote, deposit],
  )
  const example = useMemo(() => (quote && !deposit ? planOnce(quote, EXAMPLE, speed) : undefined), [quote, deposit, speed])
  const plan = review ?? plans.get(speed)
  const chosen = typeof plan === 'object' ? plan : undefined
  const name = RAILS[chosen?.rail ?? rail].name
  const landing = landingOf(pool)
  const overspent = held !== undefined && deposit !== undefined && deposit > held

  function setUpForCloak() {
    setSettingUp(true)
    setSetupError(undefined)
    void sponsorUsdcAccount(account)
      .then(requote, (error: unknown) => setSetupError(`Set-up failed: ${errorText(error)}`))
      .finally(() => setSettingUp(false))
  }

  async function send(sending: Plan) {
    await funding.start(sending)
    requote()
  }

  const form = idle && !locked
  const paying = funding.plans.some(funding.isPaying)

  return (
    <div className="fund">
      <main>
        <PlanList flow={funding} from="your wallet" to="your private account" keyOwner="your wallet" holdDeposits={Boolean(locked || closed)} />
        {idle && locked}
        {form && choosingRail && (
          <>
            <StepTitle>Who should carry it?</StepTitle>
            <RailChoice
              name={`rail-${account.name}`}
              offered={offeredRails(NIMBUS_GATEWAY_TOKEN).filter((id) => (forPredictions ? !ONE_BALANCE_PER_WALLET[id] : id !== 'cloak' || Boolean(pool?.live)))}
              picked={rail}
              onPick={setRail}
              deposit={deposit || EXAMPLE}
              onQuote={keep}
              speed={picked}
              recipient={recipient}
              planFor={planOnce}
              feeOf={feeOf}
            />
            <button className="wide" onClick={() => setChoosingRail(false)}>
              Use {RAILS[rail].name}
            </button>
          </>
        )}
        {form && !choosingRail && !review && (
          <>
            <label className="box" htmlFor={`amount-${account.name}`}>
              <span className="box-head">
                USDC to your {forPredictions ? 'predictions' : 'private'} account
                {held !== undefined && (
                  <span>
                    Balance {usd(held)}{' '}
                    <button type="button" className="link" disabled={held === 0n} onClick={() => setAmount(dollarsText(held))}>
                      Max
                    </button>
                  </span>
                )}
              </span>
              <input
                id={`amount-${account.name}`}
                inputMode="decimal"
                autoComplete="off"
                placeholder="0.00"
                value={amount}
                onChange={(event) => setAmount(typedAmount(event.target.value, amount))}
              />
            </label>
            <fieldset>
              <legend>How fast</legend>
              {speeds.map(({ level: option, label }) => {
                const offer = plans.get(option)
                return (
                  <label key={option} className="choice">
                    <input type="radio" name={`speed-${account.name}`} checked={option === speed} onChange={() => setSpeed(option)} />
                    <strong>{label}</strong>
                    <span className="note">{typeof offer === 'object' && `${usdUp(totals(offer).fee)} fee`}</span>
                    <span className="more">{typeof offer === 'string' ? offer : spacing(rail, option)}</span>
                  </label>
                )
              })}
              <p className="through">
                Through {name}.{' '}
                <button className="link" onClick={() => setChoosingRail(true)}>
                  Change
                </button>
              </p>
            </fieldset>
            {setup === 'sponsor' && (
              <div className="warn">
                <p>
                  Cloak needs a USDC account in your private account. We create it, and {forPredictions ? 'it can never be closed' : 'only the pool can close it'}. This is public, so do it well before you deposit.
                </p>
                <button disabled={settingUp} onClick={setUpForCloak}>
                  {settingUp ? 'Setting up…' : 'Set up for Cloak'}
                </button>
                {setupError && <p className="error">{setupError}</p>}
              </div>
            )}
            {chosen && !quoteError && <FundCosts plan={chosen} landing={landing} />}
            <div className="foot">
              <p>
                {quoteError
                  ? `No quote yet: ${quoteError}. Trying again.`
                  : amountProblem(amount) ?? (overspent ? `You have ${usd(held)}.` : quote ? undefined : 'Loading…')}
              </p>
              {closed && <p>{closed}</p>}
              {!closed && room !== undefined && chosen && totals(chosen).arrives > room && (
                <p className="warn">The pool takes {usd(room)} more from you. The rest waits in your private account, and taking it out costs fees.</p>
              )}
              <button className="wide" disabled={!chosen || overspent || !ready || setup !== 'ready' || Boolean(closed)} onClick={() => setReview(chosen)}>
                Continue
              </button>
            </div>
          </>
        )}
        {form && review && (
          <FundReview review={review} speed={speed} busy={busy} landing={landing} ready={ready && !closed} onSend={() => void send(review)} onBack={() => setReview(undefined)} />
        )}
        {status && <p className="status">{status}</p>}
      </main>
      <FundCrowd plan={form ? (chosen ?? (typeof example === 'object' ? example : undefined)) : undefined} unread={quoteError !== undefined} sending={review !== undefined} open={!idle} paying={paying} />
    </div>
  )
}
