import { address } from '@solana/kit'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./rails.ts', async () => ({ RAILS: (await import('@shhh/rails/meta')).RAIL_META }))
vi.mock('@shhh/rails', async (original) => ({ ...(await original<typeof import('@shhh/rails')>()), openJournal: () => new Promise(() => {}) }))

const MAIN = address('97rSMQUukMDjA7PYErccyx7ZxbHvSDaeXp2ig5BwSrTf')
const ALIAS = address('9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM')
const SEEN_WARNING = 'One RPC provider serves both your wallet and your private account in this app'
const SEEN_SEPARATE = 'so no provider gets both addresses from this panel'
const EXIT_FLOW = 'Your private account deposits USDC into a privacy rail'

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
  vi.doMock('./config.ts', () => ({ OWNER_RPC_URL: urls.owner, ALIAS_RPC_URL: urls.alias, EXIT_RPC_URL: urls.exit, NIMBUS_GATEWAY_TOKEN: undefined, SERVER_URL: 'https://server.example' }))
}

async function exitPage(urls: { owner: string; alias: string; exit: string }) {
  configure(urls)
  const { Exit } = await import('./Exit.tsx')
  return renderToStaticMarkup(<Exit main={{ address: MAIN } as never} funder={undefined} alias={{ address: ALIAS } as never} />)
}

async function seenPanel(urls: { owner: string; alias: string }) {
  configure(urls)
  const { Seen } = await import('./Seen.tsx')
  return renderToStaticMarkup(<Seen main={MAIN} alias={ALIAS} ownerRpc={{} as never} />)
}

beforeEach(() => vi.resetModules())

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
})
