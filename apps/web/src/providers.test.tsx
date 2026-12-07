import { address } from '@solana/kit'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextStep } from './plans.ts'
import type { Quote } from './quote.ts'
import { SHARED_EXIT_RPC } from './railCopy.ts'

vi.mock('./rails.ts', async () => ({ RAILS: (await import('@shhh/rails/meta')).RAIL_META }))
vi.mock('@shhh/rails', async (original) => ({ ...(await original<typeof import('@shhh/rails')>()), openJournal: () => new Promise(() => {}) }))

const MAIN = address('97rSMQUukMDjA7PYErccyx7ZxbHvSDaeXp2ig5BwSrTf')
const ALIAS = address('9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM')
const SEEN_WARNING = 'One RPC provider serves both your wallet and your private account in this app'
const SEEN_SEPARATE = 'so no provider gets both addresses from this panel'
const EXIT_FLOW = 'Your private account deposits USDC into a privacy rail'
const escaped = (text: string) => text.replaceAll("'", '&#x27;')
const USDC = 1_000_000n
const DAY = 86_400_000
const BIG_CROWD = { windowMs: 7 * DAY, deposits: Array.from({ length: 10_000 }, () => ({ amount: 500n * USDC, at: Date.now() - DAY })) }
const QUOTE: Quote = { rail: 'privacy-cash', terms: { minWithdrawal: USDC, fee: (gross: bigint) => gross / 1_000n }, crowd: BIG_CROWD }
const SUM_LINK = 'The payments add up to your deposit minus 0.1%, so anyone can match them.'
const FUND_RPC = 'Wallet and private account use different RPC providers: yes'
const DIRECT_EXIT_WARNING = "This exit reads the fresh wallet through your private account&#x27;s RPC"
const OPEN_PLAN = [
  { id: 'p1:deposit', atMs: 0, action: { kind: 'deposit', amount: 10n, plan: 'p1', rail: 'privacy-cash', ownerHash: 'h' }, state: 'planned' },
  { id: 'p1:withdraw-0', atMs: 60_000, action: { kind: 'withdraw', amount: 5n }, state: 'planned' },
] as const

const ONE_PROVIDER: [string, string, string][] = [
  ['two hosts of one provider', 'https://mainnet.helius-rpc.com/?api-key=a', 'https://staked.helius-rpc.com/?api-key=b'],
  ['a trailing dot', 'https://mainnet.helius-rpc.com./', 'https://staked.helius-rpc.com'],
  ['one IP on two ports', 'http://10.0.0.5:8899', 'http://10.0.0.5:8900'],
]
const TWO_PROVIDERS: [string, string, string][] = [
  ['two providers', 'https://mainnet.helius-rpc.com', 'https://api.mainnet-beta.solana.com'],
  ['two IPs sharing their last two octets', 'http://10.0.3.4:8899', 'http://192.168.3.4:8899'],
]

function configure(urls: { owner: string; alias: string; exit?: string }) {
  vi.stubGlobal('window', { location: { origin: 'https://app.example' } })
  vi.stubEnv('VITE_OWNER_RPC_URL', urls.owner)
  vi.stubEnv('VITE_ALIAS_RPC_URL', urls.alias)
  vi.stubEnv('VITE_EXIT_RPC_URL', urls.exit)
  vi.stubEnv('VITE_NIMBUS_GATEWAY_TOKEN', '')
}

async function exitPage(urls: { owner: string; alias: string; exit: string }) {
  configure(urls)
  const { Exit } = await import('./Exit.tsx')
  return renderToStaticMarkup(<Exit main={{ address: MAIN } as never} funder={undefined} account={{ name: 'trading', signer: { address: ALIAS }, other: MAIN } as never} />)
}

async function fundPage(urls: { owner: string; alias: string }) {
  configure(urls)
  const { Fund } = await import('./Fund.tsx')
  return renderToStaticMarkup(
    <Fund main={{ address: MAIN } as never} account={{ name: 'trading', signer: { address: ALIAS }, other: MAIN } as never} visible onOpenPlan={() => {}} />,
  )
}

async function seenPanel(urls: { owner: string; alias: string }) {
  configure(urls)
  const { Seen } = await import('./Seen.tsx')
  return renderToStaticMarkup(<Seen main={MAIN} account={{ name: 'trading', signer: { address: ALIAS } } as never} ownerRpc={{} as never} />)
}

async function funding(urls: { owner: string; alias: string }, quote = QUOTE) {
  configure(urls)
  const [{ fundingPlan }, { FundCrowd, FundReview }, { SHARED_RPC_REASON }] = await Promise.all([import('./quote.ts'), import('./FundReview.tsx'), import('./config.ts')])
  const plan = fundingPlan(quote, 100n * USDC, 'max')
  if (typeof plan === 'string') throw new Error(plan)
  return {
    plan,
    reason: SHARED_RPC_REASON && escaped(SHARED_RPC_REASON),
    review: renderToStaticMarkup(<FundReview review={plan} speed="max" busy={false} ready landing={undefined} onSend={() => {}} onBack={() => {}} />),
    crowd: renderToStaticMarkup(<FundCrowd plan={plan} unread={false} sending={false} open={false} paying={false} />),
  }
}

async function directExit(urls: { owner: string; alias: string }) {
  configure(urls)
  const { DirectExit } = await import('./DirectExit.tsx')
  const pool = { live: undefined, health: undefined, waitsForMark: false, pollError: undefined, busy: false, status: undefined, act: () => {} }
  return renderToStaticMarkup(<DirectExit main={{ address: MAIN } as never} funder={undefined} account={{ name: 'trading', signer: { address: ALIAS }, other: MAIN } as never} pool={pool as never} />)
}

function previewing(ops: readonly object[] = []) {
  vi.doMock('./usePlans.ts', async (original) => {
    const { quotedPlan } = await import('./quote.ts')
    return {
      ...(await original<typeof import('./usePlans.ts')>()),
      usePlans: (_: unknown, rail: { token: string; sharedRpc: string | undefined }) => ({
        ready: true,
        plans: ops.length ? [{ id: 'p1', ops, rail: 'privacy-cash', next: nextStep(ops as never, 0) }] : [],
        idle: true,
        busy: false,
        format: String,
        sharedRpc: rail.sharedRpc,
        draft: rail.token === 'USDC' ? quotedPlan(QUOTE, 100n * USDC, [{ amount: 10n * USDC, atMs: 0 }], rail.sharedRpc) : undefined,
      }),
    }
  })
}

beforeEach(() => {
  vi.resetModules()
  vi.doUnmock('./usePlans.ts')
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('RPC providers', () => {
  it.each([...ONE_PROVIDER, ...TWO_PROVIDERS])("keeps exits on whether or not the exit RPC shares a provider with the wallet's or private account's RPC: %s", async (_, a, b) => {
    expect(await exitPage({ owner: a, alias: 'https://alias.example', exit: b })).toContain(EXIT_FLOW)
    expect(await exitPage({ owner: 'https://owner.example', alias: a, exit: b })).toContain(EXIT_FLOW)
  })

  it.each(ONE_PROVIDER)('lets the panel read through one provider, warning first that it can link both sides and never claiming it gets only one: %s', async (_, a, b) => {
    const html = await seenPanel({ owner: a, alias: b })
    expect(html.indexOf(SEEN_WARNING)).toBeGreaterThan(-1)
    expect(html.indexOf(SEEN_WARNING)).toBeLessThan(html.indexOf('The check covers'))
    expect(html).not.toContain(SEEN_SEPARATE)
    expect(html).toMatch(/<button>Look<\/button>/)
  })

  it.each(TWO_PROVIDERS)('reads %s with no warning', async (_, a, b) => {
    const html = await seenPanel({ owner: a, alias: b })
    expect(html).not.toContain(SEEN_WARNING)
    expect(html).toContain(SEEN_SEPARATE)
    expect(html).toMatch(/<button>Look<\/button>/)
  })

  it.each(ONE_PROVIDER)('marks a funding plan weak with the reason in the review and the side panel, whatever the crowd, when the wallet and private account share a provider: %s', async (_, a, b) => {
    const { plan, reason, review, crowd } = await funding({ owner: a, alias: b })
    expect(plan.bits!.every((bits) => bits === 0)).toBe(true)
    expect(review).toContain(`<dt>Weak privacy</dt><dd>${reason}</dd>`)
    expect(review).not.toContain(FUND_RPC)
    expect(crowd).toContain(`<strong>Weak</strong><p>${reason}</p>`)
  })

  it.each(ONE_PROVIDER)('gives both reasons when MagicBlock pays out equal parts and one provider serves both sides: %s', async (_, a, b) => {
    const { reason, review, crowd } = await funding({ owner: a, alias: b }, { ...QUOTE, rail: 'magicblock' })
    expect(review).toContain(`<dd>${reason} ${SUM_LINK}</dd>`)
    expect(crowd).toContain(`<strong>Weak</strong><p>${reason} ${SUM_LINK}</p>`)
  })

  it.each(ONE_PROVIDER)('warns above Exit that the direct exit reads the fresh wallet through the provider that serves both sides: %s', async (_, a, b) => {
    const html = await directExit({ owner: a, alias: b })
    expect(html.indexOf(DIRECT_EXIT_WARNING)).toBeGreaterThan(-1)
    expect(html.indexOf(DIRECT_EXIT_WARNING)).toBeLessThan(html.indexOf('>Exit</button>'))
  })

  it.each(ONE_PROVIDER)("warns on the exit's SOL step before Deposit again that one provider serves the wallet and private account: %s", async (_, a, b) => {
    previewing(OPEN_PLAN)
    const html = await exitPage({ owner: a, alias: b, exit: 'https://exit.example' })
    const { SHARED_RPC_REASON } = await import('./config.ts')
    const warning = html.indexOf(`<p class="warn">${escaped(SHARED_RPC_REASON!)}</p>`)
    expect(warning).toBeGreaterThan(html.indexOf('First, a little SOL.'))
    expect(warning).toBeLessThan(html.indexOf('Then, a fresh wallet.'))
  })

  it.each(ONE_PROVIDER)('warns on the Fund screen before Deposit again that one provider serves both sides: %s', async (_, a, b) => {
    previewing(OPEN_PLAN)
    const html = await fundPage({ owner: a, alias: b })
    const { SHARED_RPC_REASON } = await import('./config.ts')
    expect(html.indexOf(`<p class="warn">${escaped(SHARED_RPC_REASON!)}</p>`)).toBeGreaterThan(-1)
    expect(html.indexOf(escaped(SHARED_RPC_REASON!))).toBeLessThan(html.indexOf('Deposit again'))
  })

  it.each(ONE_PROVIDER)("scores an exit plan red with the reason when the exit RPC shares a provider with the wallet's or private account's: %s", async (_, a, b) => {
    previewing()
    for (const urls of [{ owner: a, alias: 'https://alias.example', exit: b }, { owner: 'https://owner.example', alias: a, exit: b }]) {
      const html = await exitPage(urls)
      expect(html).toContain(escaped(`Privacy score: red. ${SHARED_EXIT_RPC}`))
      expect(html).not.toContain('badge green')
      vi.resetModules()
    }
  })

  it.each(TWO_PROVIDERS)('keeps the crowd score for funding and exit plans with %s', async (_, a, b) => {
    const { plan, review, crowd } = await funding({ owner: a, alias: b })
    expect(plan.sharedRpc).toBeUndefined()
    expect(review).toContain('<dt>Strong privacy</dt><dd>Your weakest payment blends in with about')
    expect(review).toContain(FUND_RPC)
    expect(crowd).toContain('Strong privacy')
    vi.resetModules()
    expect((await funding({ owner: a, alias: b }, { ...QUOTE, rail: 'magicblock' })).review).toContain(`<dd>${SUM_LINK}</dd>`)
    vi.resetModules()
    expect(await directExit({ owner: a, alias: b })).not.toContain(DIRECT_EXIT_WARNING)
    vi.resetModules()
    previewing(OPEN_PLAN)
    expect(await fundPage({ owner: a, alias: b })).not.toContain(SEEN_WARNING)
    vi.resetModules()
    const exit = await exitPage({ owner: a, alias: b, exit: 'https://exit.example' })
    expect(exit).toContain('<span class="badge green">green</span>')
    expect(exit).not.toContain('Privacy score: red')
    expect(exit).not.toContain(SEEN_WARNING)
  })
})
