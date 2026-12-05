import { type Chunk, chunkBits, type Deposit, grossFor, level, planFunding, type PrivacyLevel, type RailTerms } from '@nameless/core'
import { type Journal, type Op, openJournal, privacyCash, type RailSession } from '@nameless/rails'
import type { Address } from '@solana/kit'
import { Connection, VersionedTransaction } from '@solana/web3.js'
import { useEffect, useRef, useState } from 'react'
import { ALIAS_RPC_URL, ORIGIN, OWNER_RPC_URL, SERVER_URL } from './config.ts'
import { parseAmount, usd } from './format.ts'
import type { MainWallet } from './wallet.ts'

const JOURNAL = 'nameless-funding'
const DEPOSIT_OP = 'deposit'
const LEVELS: { level: PrivacyLevel; label: string; spacing: string }[] = [
  { level: 'fast', label: 'Fast', spacing: 'one withdrawal right away' },
  { level: 'balanced', label: 'Balanced', spacing: '3 withdrawals a few minutes apart' },
  { level: 'max', label: 'Max', spacing: '5 withdrawals over a few hours, keep this tab open' },
]

const owner = new Connection(OWNER_RPC_URL, 'confirmed')
const recipient = new Connection(ALIAS_RPC_URL, 'confirmed')

function railOwner(main: MainWallet) {
  return {
    address: main.address,
    signMessage: main.signMessage,
    async signTransaction(transaction: VersionedTransaction) {
      return VersionedTransaction.deserialize(await main.signTransaction(transaction.serialize()))
    },
  }
}

const openSession = (main: MainWallet, alias: Address, plan: string) =>
  privacyCash.open(railOwner(main), {
    connections: { owner, recipient },
    keyBasePath: `${ORIGIN}/circuit2/transaction2`,
    keepOut: [alias],
    origin: ORIGIN,
    plan,
  })

type Plan = { id: string; deposit: bigint; chunks: Chunk[]; terms: RailTerms; bits: number[] }

async function crowd(): Promise<{ windowMs: number; deposits: Deposit[] }> {
  const response = await fetch(`${SERVER_URL}/crowd`)
  if (!response.ok) throw new Error(`crowd data unavailable (${response.status})`)
  const body = (await response.json()) as { windowMs: number; deposits: [string, number][] }
  if (body.deposits.length === 0) throw new Error('crowd data still loading on the server, try again in a few minutes')
  return { windowMs: body.windowMs, deposits: body.deposits.map(([amount, at]) => ({ amount: BigInt(amount), at })) }
}

export function Fund({ main, alias }: { main: MainWallet; alias: Address }) {
  const [amount, setAmount] = useState('')
  const [privacyLevel, setLevel] = useState<PrivacyLevel>('balanced')
  const [plan, setPlan] = useState<Plan>()
  const [ops, setOps] = useState<Op[]>([])
  const [status, setStatus] = useState<string>()
  const [busy, setBusy] = useState(false)
  const journal = useRef<Journal>(undefined)
  const session = useRef<RailSession>(undefined)

  useEffect(() => {
    let closed = false
    openJournal(JOURNAL).then(
      async (opened) => {
        if (closed) return opened.close()
        journal.current = opened
        setOps(await opened.resume())
      },
      (error: unknown) => setStatus(`Funding is open in another tab (${String(error)})`),
    )
    return () => {
      closed = true
      void journal.current?.close()
    }
  }, [])

  const deposit = parseAmount(amount, 6)
  const depositOp = ops.find((op) => op.id === DEPOSIT_OP)
  const planId = depositOp?.action.kind === 'deposit' ? depositOp.action.plan : plan?.id

  async function step(label: string, work: () => Promise<void>) {
    setBusy(true)
    setStatus(`${label}…`)
    try {
      await work()
      setStatus(undefined)
    } catch (error) {
      setStatus(`${label} stopped: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      if (journal.current) setOps(await journal.current.resume())
      setBusy(false)
    }
  }

  async function preview() {
    const id = crypto.randomUUID()
    session.current = await openSession(main, alias, id)
    const terms = await session.current.terms()
    const chunks = planFunding(deposit!, privacyLevel, terms)
    const { windowMs, deposits } = await crowd()
    const now = Date.now()
    const bits = chunks.map((chunk) =>
      chunkBits(
        {
          gross: grossFor(chunk.amount, terms.fee),
          arrivesAt: now + chunk.atMs,
          depositAt: now,
          ownDeposit: deposit!,
          sameToken: true,
          windowMs,
          fee: terms.fee,
        },
        deposits,
      ),
    )
    setPlan({ id, deposit: deposit!, chunks, terms, bits })
  }

  async function fund() {
    const opened = journal.current!
    await opened.add([
      { id: DEPOSIT_OP, atMs: 0, action: { kind: 'deposit', amount: plan!.deposit, plan: plan!.id }, state: 'planned' },
      ...plan!.chunks.map((chunk, i) => ({
        id: `withdraw-${i}`,
        atMs: chunk.atMs,
        action: { kind: 'withdraw' as const, amount: chunk.amount },
        state: 'planned' as const,
      })),
    ])
    await opened.run(DEPOSIT_OP, { railBalance: 0n, delta: plan!.deposit }, (onSigned) =>
      session.current!.deposit(plan!.deposit, onSigned),
    )
    await withdrawals()
  }

  async function withdrawals() {
    const opened = journal.current!
    session.current ??= await openSession(main, alias, planId!)
    const rail = session.current
    const { fee } = await rail.terms()
    for (;;) {
      const current = await opened.resume()
      setOps(current)
      const landed = current.find((op) => op.id === DEPOSIT_OP)?.doneAt
      const next = current.find((op) => op.action.kind === 'withdraw' && (op.state === 'planned' || op.state === 'failed'))
      if (!landed || !next) return
      const wait = landed + next.atMs - Date.now()
      if (wait > 0) {
        setStatus(`Next withdrawal to your private account in ${Math.ceil(wait / 60_000)} min. Keep this tab open.`)
        await new Promise((resolve) => setTimeout(resolve, Math.min(wait, 30_000)))
        continue
      }
      await opened.run(next.id, { railBalance: await rail.balance(), delta: -grossFor(next.action.amount, fee) }, () =>
        rail.withdrawTo(alias, next.action.amount),
      )
    }
  }

  async function settle() {
    const opened = journal.current!
    for (const op of ops.filter((candidate) => candidate.state === 'unknown')) {
      if (op.action.kind === 'deposit') await opened.settle(op.id, { owner })
      else {
        session.current ??= await openSession(main, alias, planId!)
        await opened.settle(op.id, { railBalance: await session.current.balance(), recipient })
      }
    }
  }

  const unknown = ops.some((op) => op.state === 'unknown')
  const pending = ops.some((op) => op.action.kind === 'withdraw' && (op.state === 'planned' || op.state === 'failed'))
  const finished = ops.length > 0 && !pending && !unknown

  return (
    <section>
      <h2>Fund privately</h2>
      {ops.length === 0 && (
        <>
          <p>
            Your wallet deposits USDC into Privacy Cash. Privacy Cash then pays round amounts that differ from your deposit
            to your private account, so nothing on-chain links the two. Your deposit itself is public and analytics firms
            label it as a privacy-pool deposit.
          </p>
          <input placeholder="USDC to deposit" value={amount} onChange={(event) => setAmount(event.target.value)} />
          <div className="row">
            {LEVELS.map((option) => (
              <button
                key={option.level}
                className={option.level === privacyLevel ? 'selected' : ''}
                onClick={() => {
                  setLevel(option.level)
                  setPlan(undefined)
                }}
              >
                {option.label}
              </button>
            ))}
          </div>
          <p>{LEVELS.find((option) => option.level === privacyLevel)?.spacing}</p>
          {!plan && (
            <button disabled={busy || !deposit} onClick={() => step('Preparing', preview)}>
              Preview fees and timing
            </button>
          )}
          {plan && (
            <>
              <table>
                <thead>
                  <tr>
                    <th>Arrives</th>
                    <th>Amount</th>
                    <th>Rail fee</th>
                    <th>Blends in with</th>
                  </tr>
                </thead>
                <tbody>
                  {plan.chunks.map((chunk, i) => (
                    <tr key={i}>
                      <td>{chunk.atMs === 0 ? 'right away' : `after ${Math.round(chunk.atMs / 60_000)} min`}</td>
                      <td>{usd(chunk.amount)}</td>
                      <td>{usd(grossFor(chunk.amount, plan.terms.fee) - chunk.amount)}</td>
                      <td className={level(plan.bits[i] ?? 0)}>~{Math.round(2 ** (plan.bits[i] ?? 0))} deposits</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p>
                Arrives: {usd(plan.chunks.reduce((sum, chunk) => sum + chunk.amount, 0n))}. Rail fees:{' '}
                {usd(plan.chunks.reduce((sum, chunk) => sum + grossFor(chunk.amount, plan.terms.fee) - chunk.amount, 0n))}.
                Left in Privacy Cash under this plan: {usd(plan.deposit - plan.chunks.reduce((sum, chunk) => sum + grossFor(chunk.amount, plan.terms.fee), 0n))}.
                Same token in and out, and amounts plus timing can still narrow who you are in a small crowd.
              </p>
              <p className={level(Math.min(...plan.bits))}>
                Privacy score: {level(Math.min(...plan.bits))}, your weakest withdrawal blends in with about{' '}
                {Math.round(2 ** Math.min(...plan.bits))} comparable Privacy Cash deposits from the last 7 days, after
                penalties for short waits and using the same token in and out.
              </p>
              <ul className="checklist">
                <li>Proof made in this browser: yes</li>
                <li>Wallet and private account use different RPC providers: yes</li>
                <li>The Privacy Cash relayer sees your IP and both sides: use a VPN</li>
                <li>Our sponsor sees your private account's trades and your IP; it never sees your wallet</li>
                <li>Our server keeps no logs of IPs or accounts</li>
              </ul>
              <button disabled={busy} onClick={() => step('Funding', fund)}>
                Deposit {usd(plan.deposit)} and start
              </button>
            </>
          )}
        </>
      )}
      {ops.length > 0 && (
        <>
          <table>
            <tbody>
              {ops.map((op) => (
                <tr key={op.id}>
                  <td>{op.action.kind === 'deposit' ? 'Deposit from your wallet' : 'To your private account'}</td>
                  <td>{usd(op.action.amount)}</td>
                  <td>{op.state}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {unknown && (
            <button disabled={busy} onClick={() => step('Checking', settle)}>
              Check what happened
            </button>
          )}
          {!unknown && pending && (
            <button disabled={busy} onClick={() => step('Funding', withdrawals)}>
              Continue
            </button>
          )}
          {finished && (
            <p>
              Funding finished. What the plan left in Privacy Cash stays there under this plan: keep this browser's site
              data, it holds the only key to it.
            </p>
          )}
        </>
      )}
      {status && <p className="status">{status}</p>}
    </section>
  )
}
