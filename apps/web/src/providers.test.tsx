import { address } from '@solana/kit'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SHARED_RPC } from './railCopy.ts'

vi.mock('./rails.ts', async () => ({ RAILS: (await import('@shhh/rails/meta')).RAIL_META }))
vi.mock('@shhh/rails', async (original) => ({ ...(await original<typeof import('@shhh/rails')>()), openJournal: () => new Promise(() => {}) }))

const MAIN = address('97rSMQUukMDjA7PYErccyx7ZxbHvSDaeXp2ig5BwSrTf')
const ALIAS = address('9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM')
const SEEN_WARNING = 'One RPC provider serves both your wallet and your private account in this app'
const SEEN_SEPARATE = 'so no provider gets both addresses from this panel'
const EXIT_FLOW = 'Your private account deposits USDC into a privacy rail'
const escaped = (text: string) => text.replaceAll("'", '&#x27;')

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
  return renderToStaticMarkup(<Exit main={{ address: MAIN } as never} funder={undefined} alias={{ address: ALIAS } as never} />)
}

async function fundPage(urls: { owner: string; alias: string }) {
  configure(urls)
  const { Fund } = await import('./Fund.tsx')
  return renderToStaticMarkup(<Fund main={{ address: MAIN } as never} aliasSigner={{ address: ALIAS } as never} />)
}

async function seenPanel(urls: { owner: string; alias: string }) {
  configure(urls)
  const { Seen } = await import('./Seen.tsx')
  return renderToStaticMarkup(<Seen main={MAIN} alias={ALIAS} ownerRpc={{} as never} />)
}

function previewing() {
  vi.doMock('./usePlans.ts', async (original) => ({
    ...(await original<typeof import('./usePlans.ts')>()),
    usePlans: (_: unknown, rail: { token: string; sharedRpc: string | undefined }) => ({
      ready: true,
      plans: [],
      idle: true,
      busy: false,
      format: String,
      sharedRpc: rail.sharedRpc,
      draft:
        rail.token === 'USDC'
          ? { id: 'p1', rail: 'privacy-cash', deposit: 100_000_000n, chunks: [{ amount: 10_000_000n, atMs: 0 }], terms: { minWithdrawal: 0n, fee: () => 0n }, bits: [8], sharedRpc: rail.sharedRpc }
          : undefined,
    }),
  }))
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

  it.each(ONE_PROVIDER)('scores a funding plan red with the reason when the wallet and private account share a provider: %s', async (_, a, b) => {
    previewing()
    const html = await fundPage({ owner: a, alias: b })
    expect(html).toContain(escaped(`Privacy score: red. ${SHARED_RPC.fund}`))
    expect(html).not.toContain('badge green')
  })

  it.each(ONE_PROVIDER)("scores an exit plan red with the reason when the exit RPC shares a provider with the wallet's or private account's: %s", async (_, a, b) => {
    previewing()
    for (const urls of [{ owner: a, alias: 'https://alias.example', exit: b }, { owner: 'https://owner.example', alias: a, exit: b }]) {
      const html = await exitPage(urls)
      expect(html).toContain(escaped(`Privacy score: red. ${SHARED_RPC.exit}`))
      expect(html).not.toContain('badge green')
      vi.resetModules()
    }
  })

  it.each(TWO_PROVIDERS)('keeps the crowd score for funding and exit plans with %s', async (_, a, b) => {
    previewing()
    const fund = await fundPage({ owner: a, alias: b })
    vi.resetModules()
    const exit = await exitPage({ owner: a, alias: b, exit: 'https://exit.example' })
    for (const html of [fund, exit]) {
      expect(html).toContain('<span class="badge green">green</span>')
      expect(html).not.toContain('Privacy score: red')
    }
  })
})
