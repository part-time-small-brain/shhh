import { RAIL_META } from '@shhh/rails/meta'
import { type Address, address, getAddressEncoder } from '@solana/kit'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./config.ts', () => ({ ALIAS_RPC_URL: 'https://alias.example', SERVER_URL: 'https://server.example' }))
let { assertFreshExit, confirmed, lookupTables, phoenixAccounts, runningSponsor, sponsorSigner } = await import('./chain.ts')
let { RegionBlocked } = await import('./plans.ts')

const MAIN = address('97rSMQUukMDjA7PYErccyx7ZxbHvSDaeXp2ig5BwSrTf')
const ALIAS = address('9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM')
const OTHER = address('EXntTHNmsPq6PU24cMxgo4CzcAwxWA9VP4gpdpKbUDVk')
const SPONSOR = address('4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T')
const FRESH = address('CFupopDymBDnia6zh8vRxY6oKJp8WPaKahv4ooFebyEw')
const main = { address: MAIN, accounts: [MAIN] } as never
const none = async () => []
const sponsorAnswers = (status: number, body: unknown) => vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }))

describe('confirmed', () => {
  afterEach(() => vi.restoreAllMocks())

  it('finds a transaction that landed while the tab slept past its expiry, instead of inviting a second one', async () => {
    let landed = true
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_, init) => {
      const { id, method, params } = JSON.parse(String(init?.body)) as { id: string; method: string; params: [unknown, { searchTransactionHistory?: boolean }?] }
      const found = landed && params[1]?.searchTransactionHistory ? { slot: 1, confirmations: null, err: null, confirmationStatus: 'finalized' } : null
      return Response.json({ jsonrpc: '2.0', id, result: method === 'getBlockHeight' ? 500 : { context: { slot: 1 }, value: [found] } })
    })
    await expect(confirmed('5'.repeat(88) as never, 100n)).resolves.toBeUndefined()
    landed = false
    await expect(confirmed('5'.repeat(88) as never, 100n)).rejects.toThrow('expired without landing')
  })
})

describe('assertFreshExit and sponsorSigner', () => {
  beforeEach(async () => {
    vi.resetModules()
    ;({ assertFreshExit, phoenixAccounts, runningSponsor, sponsorSigner } = await import('./chain.ts'))
    ;({ RegionBlocked } = await import('./plans.ts'))
  })
  afterEach(() => vi.restoreAllMocks())

  it('still refuses the main wallet and allows a fresh one when the server says it runs no sponsor', async () => {
    sponsorAnswers(200, { feePayer: null })
    await expect(assertFreshExit(MAIN, main, undefined, ALIAS, OTHER, none)).rejects.toThrow('main wallet')
    await expect(assertFreshExit(FRESH, main, undefined, ALIAS, OTHER, none)).resolves.toBeUndefined()
  })

  it('refuses the sponsor when one runs, and refuses to judge while the sponsor cannot be read', async () => {
    sponsorAnswers(503, { error: 'sponsor starting' })
    await expect(assertFreshExit(FRESH, main, undefined, ALIAS, OTHER, none)).rejects.toThrow('sponsor starting')
    vi.restoreAllMocks()
    sponsorAnswers(404, { error: 'not found' })
    await expect(assertFreshExit(FRESH, main, undefined, ALIAS, OTHER, none)).rejects.toThrow('not found')
    vi.restoreAllMocks()
    sponsorAnswers(200, { feePayer: SPONSOR })
    await expect(assertFreshExit(SPONSOR, main, undefined, ALIAS, OTHER, none)).rejects.toThrow('this session')
  })

  it('refuses the other private account, and a wallet the other private account already exits to', async () => {
    sponsorAnswers(200, { feePayer: null })
    await expect(assertFreshExit(OTHER, main, undefined, ALIAS, OTHER, none)).rejects.toThrow('other private account')
    await assertFreshExit(FRESH, main, undefined, ALIAS, OTHER, none)
    await expect(assertFreshExit(FRESH, main, undefined, ALIAS, OTHER, none)).resolves.toBeUndefined()
    await expect(assertFreshExit(FRESH, main, undefined, OTHER, ALIAS, none)).rejects.toThrow('would link the two')
  })

  it('never signs a pool transaction for the predictions sponsor, but refuses exits to it', async () => {
    sponsorAnswers(200, { feePayer: FRESH })
    await runningSponsor('/predictions/sponsor')
    vi.restoreAllMocks()
    sponsorAnswers(200, { feePayer: SPONSOR })
    expect((await sponsorSigner()).address).toBe(SPONSOR)
    await expect(assertFreshExit(FRESH, main, undefined, ALIAS, OTHER, none)).rejects.toThrow('this session')
  })

  it('tells a geofenced region apart from a sponsor that is off or down, so the app never says predictions are coming', async () => {
    sponsorAnswers(451, { error: 'not available in your region' })
    await expect(runningSponsor('/predictions/sponsor')).rejects.toBeInstanceOf(RegionBlocked)
    vi.restoreAllMocks()
    sponsorAnswers(503, { error: 'sponsor starting' })
    await expect(runningSponsor('/predictions/sponsor')).rejects.not.toBeInstanceOf(RegionBlocked)
    vi.restoreAllMocks()
    sponsorAnswers(200, { feePayer: null })
    await expect(runningSponsor('/predictions/sponsor')).resolves.toBeUndefined()
  })

  it('tells a geofenced region apart from a Phoenix read that failed, so the Trade screen stops retrying', async () => {
    sponsorAnswers(451, { error: 'not available in your region' })
    await expect(phoenixAccounts()).rejects.toBeInstanceOf(RegionBlocked)
    vi.restoreAllMocks()
    sponsorAnswers(502, { error: 'upstream unavailable' })
    await expect(phoenixAccounts()).rejects.not.toBeInstanceOf(RegionBlocked)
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
    await expect(assertFreshExit(FRESH, main, undefined, ALIAS, OTHER, none)).rejects.toThrow('sponsor starting')
    vi.restoreAllMocks()
    sponsorAnswers(200, { feePayer: FRESH })
    await expect(assertFreshExit(FRESH, main, undefined, ALIAS, OTHER, none)).rejects.toThrow('this session')
    await expect(assertFreshExit(SPONSOR, main, undefined, ALIAS, OTHER, none)).rejects.toThrow('this session')
    vi.restoreAllMocks()
    sponsorAnswers(200, { feePayer: null })
    await expect(assertFreshExit(SPONSOR, main, undefined, ALIAS, OTHER, none)).rejects.toThrow('this session')
    await expect(assertFreshExit(FRESH, main, undefined, ALIAS, OTHER, none)).rejects.toThrow('this session')
  })

  it('refuses a fresh wallet whose SOL or USDC account was paid for by the main wallet, its funder or the private account', async () => {
    sponsorAnswers(200, { feePayer: null })
    const FUNDER = address('So11111111111111111111111111111111111111112')
    for (const payer of [MAIN, FUNDER, ALIAS]) {
      await expect(assertFreshExit(FRESH, main, FUNDER, ALIAS, OTHER, async () => [undefined, payer])).rejects.toThrow('paid for by an account the exit refuses')
    }
    await expect(assertFreshExit(FRESH, main, FUNDER, ALIAS, OTHER, async () => [SPONSOR, undefined])).resolves.toBeUndefined()
    vi.restoreAllMocks()
    sponsorAnswers(200, { feePayer: SPONSOR })
    await expect(assertFreshExit(FRESH, main, FUNDER, ALIAS, OTHER, async () => [SPONSOR])).rejects.toThrow('paid for by an account the exit refuses')
  })

  it('never looks up who paid for a destination it refuses outright, so no RPC learns the main wallet from an exit check', async () => {
    sponsorAnswers(200, { feePayer: null })
    const paidBy = vi.fn(async () => [])
    await expect(assertFreshExit(MAIN, main, undefined, ALIAS, OTHER, paidBy)).rejects.toThrow('main wallet')
    expect(paidBy).not.toHaveBeenCalled()
  })

  it('gives up on a server that never answers instead of leaving the check hanging', async () => {
    vi.useFakeTimers()
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise<Response>(() => {}))
    const outcome = assertFreshExit(FRESH, main, undefined, ALIAS, OTHER, none).then(() => 'fresh', (error: Error) => error.message)
    await vi.advanceTimersByTimeAsync(10_000)
    vi.useRealTimers()
    expect(await outcome).toMatch(/^our server did not answer/)
  })
})

describe('lookupTables', () => {
  const RELAY = address('5nNamRwUKNUCK272DkjaMWtghCBLwFSaGiLU5oCdwYJr')
  const lookupProgram = 'AddressLookupTab1e1111111111111111111111111'
  const tableData = (entry: string, authority?: Address) => {
    const data = new Uint8Array(56 + 32)
    data.set([1, 0, 0, 0], 0)
    data.fill(0xff, 4, 12)
    if (authority) {
      data[21] = 1
      data.set(getAddressEncoder().encode(authority), 22)
    }
    data.set(getAddressEncoder().encode(address(entry)), 56)
    return { owner: lookupProgram, data: [btoa(String.fromCharCode(...data)), 'base64'], lamports: 1, executable: false, rentEpoch: 0, space: data.length }
  }
  const answer = (accounts: object[]) =>
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(
      async () => new Response(JSON.stringify({ jsonrpc: '2.0', id: 0, result: { context: { slot: 1 }, value: accounts } })),
    )

  it("refuses a table neither listed by a rail nor owned by a rail's lookup-table authority, even when it is a real lookup table", async () => {
    const other = address('So11111111111111111111111111111111111111112')
    answer([tableData(MAIN, SPONSOR)])
    await expect(lookupTables([other])).rejects.toThrow("rails' lookup tables")
    answer([tableData(MAIN)])
    await expect(lookupTables([other])).rejects.toThrow("rails' lookup tables")
  })

  it("resolves a table Cloak's relay owns at any address, so a rotated supplemental table still works", async () => {
    const rotated = address('So11111111111111111111111111111111111111112')
    answer([tableData(MAIN, RELAY)])
    expect(await lookupTables([rotated])).toEqual({ [rotated]: [MAIN] })
  })

  it("allows exactly the listed rail tables and Cloak's relay authority", () => {
    expect(new Set(Object.values(RAIL_META).flatMap((rail) => rail.lookupTables))).toEqual(
      new Set(['HEN49U2ySJ85Vc78qprSW9y6mFDhs1NczRxyppNHjofe', '329p1x7iBASenvrerfEcBML4irzJph7dCbCR6yRemAxz', 'DJMC2S5QoQU7aXMYpFcAtTbw1i2aCKjAdhAhzJdm9b7A', '54M1BrqVSg1UGTmhH44gQPsPVyuMpmcVBkaY2wYNSVZB']),
    )
    expect(Object.values(RAIL_META).flatMap((rail) => (rail.lookupTableAuthority ? [rail.lookupTableAuthority] : []))).toEqual([RELAY])
  })

  it('resolves every rail table together, and refuses one the RPC says is not a lookup table', async () => {
    const tables = ['HEN49U2ySJ85Vc78qprSW9y6mFDhs1NczRxyppNHjofe', '329p1x7iBASenvrerfEcBML4irzJph7dCbCR6yRemAxz', 'DJMC2S5QoQU7aXMYpFcAtTbw1i2aCKjAdhAhzJdm9b7A', '54M1BrqVSg1UGTmhH44gQPsPVyuMpmcVBkaY2wYNSVZB'].map(address)
    const held = [MAIN, FRESH, ALIAS, SPONSOR]
    const accounts = held.map((entry, i) => tableData(entry, i === 1 || i === 2 ? RELAY : undefined))
    answer(accounts)
    expect(await lookupTables(tables)).toEqual({ [tables[0]!]: [MAIN], [tables[1]!]: [FRESH], [tables[2]!]: [ALIAS], [tables[3]!]: [SPONSOR] })
    answer(accounts.map((account, i) => (i === 1 ? { ...account, owner: '11111111111111111111111111111111' } : account)))
    await expect(lookupTables(tables)).rejects.toThrow(`lookup table ${tables[1]} not found`)
  })
})
