import type { Address } from '@solana/kit'
import { lazy, Suspense, useEffect, useState } from 'react'
import { ACCOUNT_NAMES, type AccountName } from './accounts.ts'
import type { Session } from './session.ts'
import type { Source } from './cover.ts'
import { DirectExit } from './DirectExit.tsx'
import { usd } from './format.ts'
import { refreshEvery } from './plans.ts'
import { PoolIn, poolSource, useAutoDeposit } from './PoolMove.tsx'
import { PredictionsTerms } from './PredictionsTerms.tsx'
import { Swap } from './Swap.tsx'
import { depositRoom, type Pool } from './usePool.ts'
import { cashSource, holdings } from './world.ts'
import './portfolio.css'

const Fund = lazy(() => import('./Fund.tsx').then((module) => ({ default: module.Fund })))
const Exit = lazy(() => import('./Exit.tsx').then((module) => ({ default: module.Exit })))
const MONEY_REFRESH_MS = 20_000
const NAMES: Record<AccountName, string> = { trading: 'Trading account', predictions: 'Predictions account' }
const ACTIONS = { deposit: 'Deposit', withdraw: 'Withdraw', move: 'Swap' } as const
const NO_CASH: Source = { free: 0n, busy: false, label: '', cost: () => 0n, takeOut: async () => Promise.reject(new Error('not enough USDC in this account')) }
export type Action = keyof typeof ACTIONS

type PredictionsGate = { sponsor: Address | undefined; blocked: boolean; allowed: boolean; onAllow: () => void }

type Props = {
  session: Session
  pool: Pool
  visible: boolean
  account: AccountName
  onAccount: (account: AccountName) => void
  action: Action
  onAction: (action: Action) => void
  predictions: PredictionsGate
  onFunding: (account: AccountName, open: boolean) => void
}

export function Portfolio({ session, pool, visible, account, onAccount, action: asked, onAction, predictions, onFunding }: Props) {
  const [opened, setOpened] = useState<readonly AccountName[]>(['trading'])
  const [money, setMoney] = useState<Awaited<ReturnType<typeof holdings>>>()
  const [moneyRound, setMoneyRound] = useState(0)
  const action = asked === 'move' && account === 'trading' ? 'deposit' : asked
  const predictionsAlias = session.accounts.predictions.signer

  useAutoDeposit(session.accounts.trading.signer, pool)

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

  const cash = money && predictions.sponsor && predictions.allowed ? cashSource(predictionsAlias, predictions.sponsor, money.cash) : NO_CASH

  const lock = !predictions.sponsor ? (
    <p className="warn">{predictions.blocked ? "Predictions aren't available where you are." : 'Predictions are off right now.'}</p>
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
        </div>
      </section>

      <section className="panel">
        <div className="tabs" role="tablist" aria-label="What to do">
          {(Object.keys(ACTIONS) as Action[]).filter((name) => name !== 'move' || account === 'predictions').map((name) => (
            <button key={name} role="tab" aria-selected={name === action} onClick={() => onAction(name)}>
              {ACTIONS[name]}
            </button>
          ))}
        </div>
        <div className="panel-body">
          {account === 'trading' && pool.status && (
            <p role="status" className="status">
              {pool.status}
            </p>
          )}
          {ACCOUNT_NAMES.map((name) => (
            <div key={name} hidden={action !== 'deposit' || account !== name}>
              {name === 'trading' && <PoolIn alias={session.accounts.trading.signer} pool={pool} />}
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
              {name === 'predictions' && cash === NO_CASH && money && money.cash > 0n && lock}
              <Suspense fallback={<p className="hint">Loading…</p>}>
                <Exit
                  main={session.main}
                  funder={session.funder}
                  account={session.accounts[name]}
                  visible={visible && action === 'withdraw' && account === name}
                  source={name === 'trading' ? poolSource(session.accounts.trading.signer, pool) : cash}
                />
              </Suspense>
              {name === 'trading' && <DirectExit main={session.main} funder={session.funder} account={session.accounts.trading} pool={pool} />}
            </div>
          ))}
          {action === 'move' &&
            account === 'predictions' &&
            (predictions.sponsor && predictions.allowed ? (
              <Swap alias={predictionsAlias} sponsor={predictions.sponsor} money={money} visible={visible} onDone={() => setMoneyRound((round) => round + 1)} />
            ) : (
              (lock ?? null)
            ))}
        </div>
      </section>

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

function closedReason({ live, reachable, blocked }: Pool): string | undefined {
  if (!live) return blocked ? "Trading isn't available where you are." : reachable ? undefined : 'Loading…'
  if (live.pool.paused) return 'Deposits are paused.'
  return depositRoom(live) === 0n ? 'The pool has no room for more from you.' : undefined
}
