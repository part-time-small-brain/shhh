import { address } from '@solana/kit'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./config.ts', () => ({ ALIAS_RPC_URL: 'https://alias.example', SERVER_URL: 'https://server.example' }))
const { assertFreshExit, lookupTables } = await import('./chain.ts')

const MAIN = address('97rSMQUukMDjA7PYErccyx7ZxbHvSDaeXp2ig5BwSrTf')
const ALIAS = address('9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM')
const SPONSOR = address('4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T')
const FRESH = address('CFupopDymBDnia6zh8vRxY6oKJp8WPaKahv4ooFebyEw')
const main = { address: MAIN, accounts: [MAIN] } as never
const sponsorAnswers = (status: number, body: unknown) => vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }))

describe('assertFreshExit', () => {
  afterEach(() => vi.restoreAllMocks())

  it('still refuses the main wallet and allows a fresh one when the server says it runs no sponsor', async () => {
    sponsorAnswers(200, { feePayer: null })
    await expect(assertFreshExit(MAIN, main, { found: undefined }, ALIAS)).rejects.toThrow('main wallet')
    await expect(assertFreshExit(FRESH, main, { found: undefined }, ALIAS)).resolves.toBeUndefined()
  })

  it('refuses the sponsor when one runs, and refuses to judge while the sponsor cannot be read', async () => {
    sponsorAnswers(503, { error: 'sponsor starting' })
    await expect(assertFreshExit(FRESH, main, { found: undefined }, ALIAS)).rejects.toThrow('sponsor starting')
    vi.restoreAllMocks()
    sponsorAnswers(404, { error: 'not found' })
    await expect(assertFreshExit(FRESH, main, { found: undefined }, ALIAS)).rejects.toThrow('not found')
    vi.restoreAllMocks()
    sponsorAnswers(200, { feePayer: SPONSOR })
    await expect(assertFreshExit(SPONSOR, main, { found: undefined }, ALIAS)).rejects.toThrow('this session')
  })
})

describe('lookupTables', () => {
  it("refuses any table but the rail's before asking the RPC, so a lying RPC can't vouch for one", async () => {
    const fetch = vi.spyOn(globalThis, 'fetch')
    const other = address('So11111111111111111111111111111111111111112')
    await expect(lookupTables([address('HEN49U2ySJ85Vc78qprSW9y6mFDhs1NczRxyppNHjofe'), other])).rejects.toThrow("rail's lookup table")
    expect(fetch).not.toHaveBeenCalled()
  })
})
