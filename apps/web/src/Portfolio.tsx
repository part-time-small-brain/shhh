import type { Address } from '@solana/kit'
import { lazy, Suspense, useEffect, useState } from 'react'
import { ACCOUNT_NAMES, type AccountName } from './accounts.ts'
import { type Session, ownerRpc } from './Connect.tsx'
import { DirectExit } from './DirectExit.tsx'
import { Fees } from './Fees.tsx'
import { usd } from './format.ts'
import { refreshEvery } from './plans.ts'
import { PoolMove } from './PoolMove.tsx'
import { PredictionsTerms } from './PredictionsTerms.tsx'
import { Seen } from './Seen.tsx'
import { Swap } from './Swap.tsx'
import { depositRoom, type Pool } from './usePool.ts'
import { holdings } from './world.ts'
import './portfolio.css'

const Fund = lazy(() => import('./Fund.tsx').then((module) => ({ default: module.Fund })))
const Exit = lazy(() => import('./Exit.tsx').then((module) => ({ default: module.Exit })))
const MONEY_REFRESH_MS = 20_000
const NAMES: Record<AccountName, string> = { trading: 'Trading account', predictions: 'Predictions account' }
const ACTIONS = { deposit: 'Deposit', withdraw: 'Withdraw', move: { trading: 'Pool', predictions: 'Swap' } } as const
type Action = keyof typeof ACTIONS

export type PredictionsGate = { sponsor: Address | undefined; blocked: boolean; allowed: boolean; onAllow: () => void }

type Props = {
  session: Session
  pool: Pool
  visible: boolean
  account: AccountName
  onAccount: (account: AccountName) => void
  predictions: PredictionsGate
  onFunding: (account: AccountName, open: boolean) => void
}

export function Portfolio({ session, pool, visible, account, onAccount, predictions, onFunding }: Props) {
  const [action, setAction] = useState<Action>('deposit')
  const [opened, setOpened] = useState<readonly AccountName[]>(['trading'])
  const [money, setMoney] = useState<Awaited<ReturnType<typeof holdings>>>()
  const [moneyRound, setMoneyRound] = useState(0)
  const predictionsAlias = session.accounts.predictions.signer

  // reading the other account's balances tells the RPC the two go together, so it loads only once asked for
  useEffect(() => {
    if (visible) setOpened((now) => (now.includes(account) ? now : [...now, account]))
  }, [visible, account])
  useEffect(
    () =>
      visible && account === 'predictions'
        ? refreshEvery(
            () => holdings(predictionsAlias.address),
            MONEY_REFRESH_MS,
            (next) => next && setMoney(next),
          )
        : undefined,
    [visible, account, predictionsAlias, moneyRound],
  )

  const lock = !predictions.sponsor ? (
    <p className="warn">{predictions.blocked ? "Predictions aren't available where you are, so there is nothing to fund." : 'Predictions are off right now, so there is nothing to fund.'}</p>
  ) : predictions.allowed ? undefined : (
    <PredictionsTerms onConfirm={predictions.onAllow} />
  )

  return (
    <div className="portfolio">
      <div className="pf-head">
        <h1>Portfolio</h1>
        <div className="seg" role="group" aria-label="Account">
          {ACCOUNT_NAMES.map((name) => (
            <button key={name} aria-pressed={name === account} onClick={() => onAccount(name)}>
              {NAMES[name]}
            </button>
          ))}
        </div>
      </div>

      <section className="panel">
        <div className="panel-body">
          {account === 'trading' ? <TradingMoney pool={pool} /> : <PredictionsMoney money={money} />}
          <p className="hint">
            {account === 'trading'
              ? 'Money comes in through a privacy service to your private account, then into the pool to trade. Taking it out runs the other way.'
              : 'Money comes in through a privacy service to your predictions account, a second private account. Bets pay out in CASH: swap it to USDC before you take money out.'}
          </p>
        </div>
      </section>

      <section className="panel">
        <div className="tabs" role="tablist" aria-label="What to do">
          {(Object.keys(ACTIONS) as Action[]).map((name) => (
            <button key={name} role="tab" aria-selected={name === action} onClick={() => setAction(name)}>
              {name === 'move' ? ACTIONS.move[account] : ACTIONS[name]}
            </button>
          ))}
        </div>
        <div className="panel-body">
          {ACCOUNT_NAMES.map((name) => (
            <div key={name} hidden={action !== 'deposit' || account !== name}>
              <Suspense fallback={<p className="hint">Loading…</p>}>
                <Fund
                  main={session.main}
                  account={session.accounts[name]}
                  visible={visible && action === 'deposit' && account === name}
                  locked={name === 'predictions' ? lock : undefined}
                  closed={name === 'trading' ? closedReason(pool) : undefined}
                  room={name === 'trading' ? poolRoom(pool) : undefined}
                  pool={name === 'trading' ? pool : undefined}
                  onOpenPlan={onFunding}
                />
              </Suspense>
            </div>
          ))}
          {opened.map((name) => (
            <div key={name} hidden={action !== 'withdraw' || account !== name} className="pf-withdraw">
              <p className="hint">
                {name === 'trading'
                  ? 'Move money from the pool to your private account first (Pool tab), or send it straight from the pool to a fresh wallet below.'
                  : 'Sell your bets and swap CASH to USDC first (Swap tab).'}
              </p>
              <Suspense fallback={<p className="hint">Loading…</p>}>
                <Exit main={session.main} funder={session.funder} account={session.accounts[name]} />
              </Suspense>
              {name === 'trading' && <DirectExit main={session.main} funder={session.funder} account={session.accounts.trading} pool={pool} />}
            </div>
          ))}
          {action === 'move' && account === 'trading' && <PoolMove alias={session.accounts.trading.signer} pool={pool} waiting={closedReason(pool)} />}
          {action === 'move' &&
            account === 'predictions' &&
            (predictions.sponsor && predictions.allowed ? (
              <Swap alias={predictionsAlias} sponsor={predictions.sponsor} money={money} onDone={() => setMoneyRound((round) => round + 1)} />
            ) : (
              (lock ?? null)
            ))}
        </div>
      </section>

      <div className="pf-foot">
        <Fees account={account} pool={pool} visible={visible} />
        {opened.map((name) => (
          <div key={name} hidden={account !== name}>
            <Seen main={session.main.address} account={session.accounts[name]} ownerRpc={ownerRpc} />
          </div>
        ))}
      </div>
    </div>
  )
}

function TradingMoney({ pool: { live, health } }: { pool: Pool }) {
  const user = live?.user
  return (
    <dl className="stats">
      <div>
        <dt>Private account</dt>
        <dd>{live ? usd(live.aliasUsdc) : '–'}</dd>
      </div>
      <div>
        <dt>Collateral in the pool</dt>
        <dd>{live ? usd(user?.collateral ?? 0n) : '–'}</dd>
      </div>
      <div>
        <dt>Equity</dt>
        <dd>{health ? usd(health.equity) : '–'}</dd>
      </div>
      <div>
        <dt>Withdrawable</dt>
        <dd>{health ? usd(health.free) : '–'}</dd>
      </div>
    </dl>
  )
}

function PredictionsMoney({ money }: { money: Awaited<ReturnType<typeof holdings>> | undefined }) {
  return (
    <dl className="stats">
      <div>
        <dt>USDC</dt>
        <dd>{money ? usd(money.usdc) : '–'}</dd>
      </div>
      <div>
        <dt>CASH</dt>
        <dd>{money ? usd(money.cash) : '–'}</dd>
      </div>
      <div>
        <dt>Total</dt>
        <dd>{money ? usd(money.usdc + money.cash) : '–'}</dd>
      </div>
    </dl>
  )
}

function poolRoom({ live }: Pool): bigint | undefined {
  if (!live) return undefined
  const left = depositRoom(live) - live.aliasUsdc
  return left > 0n ? left : 0n
}

function closedReason({ live, pollError, blocked }: Pool): string | undefined {
  if (!live) return blocked ? "Trading isn't available where you are, so don't send money." : pollError ? "Trading isn't open right now, so don't send money yet." : 'Checking that trading is open…'
  if (live.pool.paused) return 'The pool is paused, so it takes no deposits right now.'
  return depositRoom(live) === 0n ? 'The pool has no room for more from you right now.' : undefined
}
