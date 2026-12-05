import { RAIL_META } from '@nameless/rails/meta'
import { address, getAddressEncoder } from '@solana/kit'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./config.ts', () => ({ ALIAS_RPC_URL: 'https://alias.example', SERVER_URL: 'https://server.example' }))
let { assertFreshExit, lookupTables, sponsorSigner } = await import('./chain.ts')

const MAIN = address('97rSMQUukMDjA7PYErccyx7ZxbHvSDaeXp2ig5BwSrTf')
const ALIAS = address('9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM')
const SPONSOR = address('4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T')
const FRESH = address('CFupopDymBDnia6zh8vRxY6oKJp8WPaKahv4ooFebyEw')
const main = { address: MAIN, accounts: [MAIN] } as never
const sponsorAnswers = (status: number, body: unknown) => vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }))

describe('assertFreshExit and sponsorSigner', () => {
  beforeEach(async () => {
    vi.resetModules()
    ;({ assertFreshExit, sponsorSigner } = await import('./chain.ts'))
  })
  afterEach(() => vi.restoreAllMocks())

  it('still refuses the main wallet and allows a fresh one when the server says it runs no sponsor', async () => {
    sponsorAnswers(200, { feePayer: null })
    await expect(assertFreshExit(MAIN, main, undefined, ALIAS)).rejects.toThrow('main wallet')
    await expect(assertFreshExit(FRESH, main, undefined, ALIAS)).resolves.toBeUndefined()
  })

  it('refuses the sponsor when one runs, and refuses to judge while the sponsor cannot be read', async () => {
    sponsorAnswers(503, { error: 'sponsor starting' })
    await expect(assertFreshExit(FRESH, main, undefined, ALIAS)).rejects.toThrow('sponsor starting')
    vi.restoreAllMocks()
    sponsorAnswers(404, { error: 'not found' })
    await expect(assertFreshExit(FRESH, main, undefined, ALIAS)).rejects.toThrow('not found')
    vi.restoreAllMocks()
    sponsorAnswers(200, { feePayer: SPONSOR })
    await expect(assertFreshExit(SPONSOR, main, undefined, ALIAS)).rejects.toThrow('this session')
  })

  it('never signs for a sponsor the server says is not running, and keeps the one it signed for', async () => {
    sponsorAnswers(200, { feePayer: null })
    await expect(sponsorSigner()).rejects.toThrow('sponsor unavailable')
    vi.restoreAllMocks()
    sponsorAnswers(200, { feePayer: SPONSOR })
    expect((await sponsorSigner()).address).toBe(SPONSOR)
    vi.restoreAllMocks()
    const fetch = sponsorAnswers(503, { error: 'sponsor starting' })
    expect((await sponsorSigner()).address).toBe(SPONSOR)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('asks the server on every exit check even after signing for a sponsor, and refuses every sponsor it read this session', async () => {
    sponsorAnswers(200, { feePayer: SPONSOR })
    await sponsorSigner()
    vi.restoreAllMocks()
    sponsorAnswers(503, { error: 'sponsor starting' })
    await expect(assertFreshExit(FRESH, main, undefined, ALIAS)).rejects.toThrow('sponsor starting')
    vi.restoreAllMocks()
    sponsorAnswers(200, { feePayer: FRESH })
    await expect(assertFreshExit(FRESH, main, undefined, ALIAS)).rejects.toThrow('this session')
    await expect(assertFreshExit(SPONSOR, main, undefined, ALIAS)).rejects.toThrow('this session')
    vi.restoreAllMocks()
    sponsorAnswers(200, { feePayer: null })
    await expect(assertFreshExit(SPONSOR, main, undefined, ALIAS)).rejects.toThrow('this session')
    await expect(assertFreshExit(FRESH, main, undefined, ALIAS)).rejects.toThrow('this session')
  })

  it('gives up on a server that never answers instead of leaving the check hanging', async () => {
    vi.useFakeTimers()
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise<Response>(() => {}))
    const outcome = assertFreshExit(FRESH, main, undefined, ALIAS).then(() => 'fresh', (error: Error) => error.message)
    await vi.advanceTimersByTimeAsync(10_000)
    vi.useRealTimers()
    expect(await outcome).toMatch(/^our server did not answer/)
  })
})

describe('lookupTables', () => {
  it("refuses any table but the rails' before asking the RPC, so a lying RPC can't vouch for one", async () => {
    const fetch = vi.spyOn(globalThis, 'fetch')
    const other = address('So11111111111111111111111111111111111111112')
    await expect(lookupTables([address('HEN49U2ySJ85Vc78qprSW9y6mFDhs1NczRxyppNHjofe'), other])).rejects.toThrow("rails' lookup tables")
    expect(fetch).not.toHaveBeenCalled()
  })

  it("allows exactly the four tables the rails' adapters load", () => {
    expect(new Set(Object.values(RAIL_META).flatMap((rail) => rail.lookupTables))).toEqual(
      new Set(['HEN49U2ySJ85Vc78qprSW9y6mFDhs1NczRxyppNHjofe', '329p1x7iBASenvrerfEcBML4irzJph7dCbCR6yRemAxz', 'DJMC2S5QoQU7aXMYpFcAtTbw1i2aCKjAdhAhzJdm9b7A', '54M1BrqVSg1UGTmhH44gQPsPVyuMpmcVBkaY2wYNSVZB']),
    )
  })

  it('resolves every rail table together, and refuses one the RPC says is not a lookup table', async () => {
    const tables = ['HEN49U2ySJ85Vc78qprSW9y6mFDhs1NczRxyppNHjofe', '329p1x7iBASenvrerfEcBML4irzJph7dCbCR6yRemAxz', 'DJMC2S5QoQU7aXMYpFcAtTbw1i2aCKjAdhAhzJdm9b7A', '54M1BrqVSg1UGTmhH44gQPsPVyuMpmcVBkaY2wYNSVZB'].map(address)
    const held = [MAIN, FRESH, ALIAS, SPONSOR]
    const table = (entry: string) => {
      const data = new Uint8Array(56 + 32)
      data.set([1, 0, 0, 0], 0)
      data.fill(0xff, 4, 12)
      data.set(getAddressEncoder().encode(address(entry)), 56)
      return { owner: 'AddressLookupTab1e1111111111111111111111111', data: [btoa(String.fromCharCode(...data)), 'base64'], lamports: 1, executable: false, rentEpoch: 0, space: data.length }
    }
    const answer = (owners: string[]) =>
      vi.spyOn(globalThis, 'fetch').mockImplementationOnce(
        async () => new Response(JSON.stringify({ jsonrpc: '2.0', id: 0, result: { context: { slot: 1 }, value: held.map((entry, i) => ({ ...table(entry), owner: owners[i] })) } })),
      )
    const lookupProgram = 'AddressLookupTab1e1111111111111111111111111'
    answer([lookupProgram, lookupProgram, lookupProgram, lookupProgram])
    expect(await lookupTables(tables)).toEqual({ [tables[0]!]: [MAIN], [tables[1]!]: [FRESH], [tables[2]!]: [ALIAS], [tables[3]!]: [SPONSOR] })
    answer([lookupProgram, '11111111111111111111111111111111', lookupProgram, lookupProgram])
    await expect(lookupTables(tables)).rejects.toThrow(`lookup table ${tables[1]} not found`)
  })
})
