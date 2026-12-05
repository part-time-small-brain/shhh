import { type Chunk, chunkBits, type Deposit, grossFor, level, planFunding, planSweep, type PrivacyLevel, type RailTerms } from '@nameless/core'
import { type Op, openJournal, privacyCash, type RailSession } from '@nameless/rails'
import { ata, USDC_MINT } from '@nameless/sdk'
import type { Address } from '@solana/kit'
import { Connection, PublicKey, VersionedTransaction } from '@solana/web3.js'
import { useEffect, useRef, useState } from 'react'
import { tokenAmount } from './chain.ts'
import { ALIAS_RPC_URL, ORIGIN, OWNER_RPC_URL, SERVER_URL } from './config.ts'
import { parseAmount, usd } from './format.ts'
import { byPlan, depositShortfall, expectedLeft, nextStep, ownerHash } from './plans.ts'
import type { MainWallet } from './wallet.ts'

const JOURNAL = 'nameless-funding'
const RETRY_MS = 30_000
const LEVELS: { level: PrivacyLevel; label: string; spacing: string }[] = [
  { level: 'fast', label: 'Fast', spacing: 'one withdrawal 1–3 minutes after the deposit, keep this tab open' },
  { level: 'balanced', label: 'Balanced', spacing: '3 withdrawals a few minutes apart, keep this tab open' },
  { level: 'max', label: 'Max', spacing: '5 withdrawals over a few hours, keep this tab open' },
]

const owner = new Connection(OWNER_RPC_URL, 'confirmed')
const recipient = new Connection(ALIAS_RPC_URL, 'confirmed')
const journalReady = openJournal(JOURNAL)
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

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
    keyBasePath: new URL(`${import.meta.env.BASE_URL}circuit2/transaction2`, ORIGIN).href,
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
  const [draft, setDraft] = useState<Plan>()
  const [ready, setReady] = useState(false)
  const [ops, setOps] = useState<Op[]>([])
  const [status, setStatus] = useState<string>()
  const [busy, setBusy] = useState(false)
  const sessions = useRef(new Map<string, RailSession>())
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    journalReady.then(
      async (journal) => {
        setOps(await journal.resume())
        setReady(true)
      },
      (error: unknown) =>
        setStatus(`Funding is off in this tab (${error instanceof Error ? error.message : String(error)}). Close the other tab and reload.`),
    )
    return () => {
      mounted.current = false
    }
  }, [])

  const deposit = parseAmount(amount, 6)
  const plans = [...byPlan(ops)].map(([id, planOps]) => ({ id, ops: planOps, next: nextStep(planOps, Date.now()) }))
  const idle = plans.every((plan) => plan.next.kind === 'finished')

  async function step(label: string, work: () => Promise<void>) {
    setBusy(true)
    setStatus(`${label}…`)
    try {
      await work()
      setStatus(undefined)
    } catch (error) {
      setStatus(`${label} stopped: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setOps(await (await journalReady).resume())
      setBusy(false)
    }
  }

  async function sessionFor(plan: string) {
    const open = sessions.current.get(plan)
    if (open) return open
    const depositOp = ops.find((op) => op.id === `${plan}:deposit`)
    if (depositOp?.action.kind !== 'deposit' || depositOp.action.ownerHash !== (await ownerHash(plan, main.address))) {
      throw new Error('this plan was funded from a different wallet: connect that wallet to continue it')
    }
    const session = await openSession(main, alias, plan)
    sessions.current.set(plan, session)
    return session
  }

  async function assertFunded(usdcNeeded: bigint) {
    const [wallet, usdc] = await owner.getMultipleAccountsInfo([
      new PublicKey(main.address),
      new PublicKey(await ata(main.address, USDC_MINT)),
    ])
    const shortfall = depositShortfall(usdcNeeded, { lamports: BigInt(wallet?.lamports ?? 0), usdc: usdc ? tokenAmount(usdc.data) : 0n })
    if (shortfall) throw new Error(shortfall)
  }

  async function preview() {
    const id = crypto.randomUUID()
    const session = await openSession(main, alias, id)
    sessions.current.set(id, session)
    const terms = await session.terms()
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
    setDraft({ id, deposit: deposit!, chunks, terms, bits })
  }

  async function fund(plan: Plan) {
    await assertFunded(plan.deposit)
    await (await journalReady).add([
      {
        id: `${plan.id}:deposit`,
        atMs: 0,
        action: { kind: 'deposit', amount: plan.deposit, plan: plan.id, ownerHash: await ownerHash(plan.id, main.address) },
        state: 'planned',
      },
      ...plan.chunks.map((chunk, i) => ({
        id: `${plan.id}:withdraw-${i}`,
        atMs: chunk.atMs,
        action: { kind: 'withdraw' as const, amount: chunk.amount },
        state: 'planned' as const,
      })),
    ])
    setDraft(undefined)
    await depositAndRun(plan.id, plan.deposit)
  }

  async function depositAgain(plan: string, usdc: bigint) {
    await sessionFor(plan)
    await assertFunded(usdc)
    await depositAndRun(plan, usdc)
  }

  async function depositAndRun(plan: string, usdc: bigint) {
    const rail = await sessionFor(plan)
    await (await journalReady).run(`${plan}:deposit`, { railBalance: 0n, delta: usdc }, (onSigned) => rail.deposit(usdc, onSigned))
    await withdrawals(plan)
  }

  async function withdrawals(plan: string) {
    const journal = await journalReady
    const rail = await sessionFor(plan)
    const { fee } = await rail.terms()
    while (mounted.current) {
      const current = await journal.resume()
      setOps(current)
      const next = nextStep(byPlan(current).get(plan) ?? [], Date.now())
      if (next.kind !== 'withdraw') return
      if (next.waitMs > 0) {
        setStatus(`Next withdrawal to your private account in ${Math.ceil(next.waitMs / 60_000)} min. Keep this tab open.`)
        await sleep(Math.min(next.waitMs, RETRY_MS))
        continue
      }
      const gross = grossFor(next.op.action.amount, fee)
      const balance = await rail.balance()
      if (balance < gross) {
        setStatus('Waiting for Privacy Cash to show the funds for the next withdrawal. Keep this tab open.')
        await sleep(RETRY_MS)
        continue
      }
      await journal.run(next.op.id, { railBalance: balance, delta: -gross }, () => rail.withdrawTo(alias, next.op.action.amount))
    }
  }

  async function settle(plan: string, planOps: Op[]) {
    const journal = await journalReady
    for (const op of planOps.filter((candidate) => candidate.state === 'unknown')) {
      if (op.action.kind === 'deposit') await journal.settle(op.id, { owner })
      else await journal.settle(op.id, { railBalance: await (await sessionFor(plan)).balance(), recipient })
    }
  }

  async function sweep(plan: string, planOps: Op[]) {
    const rail = await sessionFor(plan)
    const balance = await rail.balance()
    const journal = await journalReady
    if (balance === 0n && expectedLeft(planOps) <= 0n) return journal.remove(planOps.map((op) => op.id))
    if (balance === 0n) throw new Error(`Privacy Cash shows nothing under this plan but it should hold ${usd(expectedLeft(planOps))}: keeping the plan, try again later`)
    const chunk = planSweep(balance, await rail.terms(), Math.max(...planOps.map((op) => op.atMs)))
    if (!chunk) throw new Error(`${usd(balance)} is left under this plan, too little to withdraw after the rail fee`)
    await journal.add([
      { id: `${plan}:withdraw-${planOps.length - 1}`, atMs: chunk.atMs, action: { kind: 'withdraw', amount: chunk.amount }, state: 'planned' },
    ])
    await withdrawals(plan)
  }

  async function discard(planOps: Op[]) {
    await (await journalReady).remove(planOps.map((op) => op.id))
  }

  return (
    <section>
      <h2>Fund privately</h2>
      {plans.map(({ id, ops: planOps, next }) => {
        const depositOp = planOps.find((op) => op.action.kind === 'deposit')
        return (
          <div key={id}>
            <table>
              <tbody>
                {planOps.map((op) => (
                  <tr key={op.id}>
                    <td>{op.action.kind === 'deposit' ? 'Deposit from your wallet' : 'To your private account'}</td>
                    <td>{usd(op.action.amount)}</td>
                    <td>{op.state}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="status">
              Plan <code>{id}</code>: back this up. This browser keeps the plan id and the key to its funds in Privacy Cash
              is your wallet's signature over it; both are needed.
            </p>
            {next.kind === 'deposit' && depositOp && (
              <>
                <button disabled={busy} onClick={() => step('Funding', () => depositAgain(id, depositOp.action.amount))}>
                  Deposit again
                </button>
                {next.discardable && (
                  <button disabled={busy} onClick={() => step('Discarding', () => discard(planOps))}>
                    Discard plan
                  </button>
                )}
              </>
            )}
            {next.kind === 'settle' && (
              <button disabled={busy} onClick={() => step('Checking', () => settle(id, planOps))}>
                Check what happened
              </button>
            )}
            {next.kind === 'withdraw' && (
              <button disabled={busy} onClick={() => step('Funding', () => withdrawals(id))}>
                Continue
              </button>
            )}
            {next.kind === 'finished' && (
              <>
                <p>
                  {next.refused.length > 0
                    ? `Privacy Cash refused ${next.refused.map((op) => usd(op.action.amount)).join(', ')}: that money is still in Privacy Cash under this plan.`
                    : 'Funding finished.'}{' '}
                  What's left stays in Privacy Cash under this plan.
                </p>
                {idle && (
                  <button disabled={busy} onClick={() => step('Withdrawing what is left', () => sweep(id, planOps))}>
                    Withdraw what's left
                  </button>
                )}
              </>
            )}
          </div>
        )
      })}
      {idle && (
        <>
          <p>
            Your wallet deposits USDC into Privacy Cash. Privacy Cash then pays round amounts that differ from your deposit
            to your private account: no direct on-chain link; amounts and timing can still narrow it, especially with Fast.
            Your deposit itself is public and analytics firms label it as a privacy-pool deposit.
          </p>
          <input
            placeholder="USDC to deposit"
            value={amount}
            disabled={busy}
            onChange={(event) => {
              setAmount(event.target.value)
              setDraft(undefined)
            }}
          />
          <div className="row">
            {LEVELS.map((option) => (
              <button
                key={option.level}
                className={option.level === privacyLevel ? 'selected' : ''}
                disabled={busy}
                onClick={() => {
                  setLevel(option.level)
                  setDraft(undefined)
                }}
              >
                {option.label}
              </button>
            ))}
          </div>
          <p>{LEVELS.find((option) => option.level === privacyLevel)?.spacing}</p>
          {!draft && (
            <button disabled={busy || !ready || !deposit} onClick={() => step('Preparing', preview)}>
              Preview fees and timing
            </button>
          )}
          {draft && (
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
                  {draft.chunks.map((chunk, i) => (
                    <tr key={i}>
                      <td>after {Math.round(chunk.atMs / 60_000)} min</td>
                      <td>{usd(chunk.amount)}</td>
                      <td>{usd(grossFor(chunk.amount, draft.terms.fee) - chunk.amount)}</td>
                      <td className={level(draft.bits[i] ?? 0)}>~{Math.round(2 ** (draft.bits[i] ?? 0))} deposits</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p>
                Arrives: {usd(draft.chunks.reduce((sum, chunk) => sum + chunk.amount, 0n))}. Rail fees:{' '}
                {usd(draft.chunks.reduce((sum, chunk) => sum + grossFor(chunk.amount, draft.terms.fee) - chunk.amount, 0n))}.
                Left in Privacy Cash under this plan: {usd(draft.deposit - draft.chunks.reduce((sum, chunk) => sum + grossFor(chunk.amount, draft.terms.fee), 0n))}.
                Same token in and out, and amounts plus timing can still narrow who you are in a small crowd.
              </p>
              <p className={level(Math.min(...draft.bits))}>
                Privacy score: {level(Math.min(...draft.bits))}, your weakest withdrawal blends in with about{' '}
                {Math.round(2 ** Math.min(...draft.bits))} comparable Privacy Cash deposits from the last 7 days, after
                penalties for short waits and using the same token in and out.
              </p>
              <ul className="checklist">
                <li>Proof made in this browser: yes</li>
                <li>Wallet and private account use different RPC providers: yes</li>
                <li>The Privacy Cash relayer sees your IP and both sides: use a VPN</li>
                <li>Our sponsor sees your private account's trades and your IP; it never sees your wallet</li>
                <li>Our server keeps no logs of IPs or accounts</li>
              </ul>
              <button disabled={busy || !ready} onClick={() => step('Funding', () => fund(draft))}>
                Deposit {usd(draft.deposit)} and start
              </button>
            </>
          )}
        </>
      )}
      {status && <p className="status">{status}</p>}
    </section>
  )
}
