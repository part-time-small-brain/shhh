import { address } from '@solana/kit'
import { afterEach, describe, expect, it, vi } from 'vitest'

const config = vi.hoisted(() => ({
  SERVER_URL: 'https://api.nameless.example',
  SCREEN_URL: 'https://screen.other.example' as string | undefined,
  sameProvider: (a: string, b: string) => new URL(a).hostname.split('.').slice(-2).join('.') === new URL(b).hostname.split('.').slice(-2).join('.'),
}))
vi.mock('./config.ts', () => config)
const { earliestFunder, screenWallet } = await import('./owner.ts')

const MAIN = address('97rSMQUukMDjA7PYErccyx7ZxbHvSDaeXp2ig5BwSrTf')
const answer = (status: number, body: string) => vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(body, { status }))

describe('screenWallet', () => {
  afterEach(() => vi.restoreAllMocks())

  it('sends the wallet in a POST body, never the URL, and lets a clear wallet through', async () => {
    const fetch = answer(200, '{"verdict":"clear"}')
    expect(await screenWallet(MAIN)).toBeUndefined()
    const [url, init] = fetch.mock.calls[0]!
    expect(String(url)).toBe('https://screen.other.example/screen')
    expect(init?.method).toBe('POST')
    expect(JSON.parse(String(init?.body))).toEqual({ address: MAIN })
  })

  it.each([
    [undefined, 'not configured'],
    ['https://screen.nameless.example', 'its own server'],
  ])('refuses without asking when the screening server is %j', async (url, refusal) => {
    const fetch = vi.spyOn(globalThis, 'fetch')
    config.SCREEN_URL = url
    expect(await screenWallet(MAIN)).toContain(refusal)
    expect(fetch).not.toHaveBeenCalled()
    config.SCREEN_URL = 'https://screen.other.example'
  })

  it.each([
    [200, '{"verdict":"blocked"}', 'failed sanctions screening'],
    [200, '{"verdict":"unknown"}', 'could not confirm'],
    [503, '{"error":"sanctions screening is not configured"}', 'could not confirm'],
    [200, '<html>', 'could not confirm'],
    [451, '{"error":"not available in your region"}', 'not available in your region'],
  ])('refuses on HTTP %i %s', async (status, body, refusal) => {
    answer(status, body)
    expect(await screenWallet(MAIN)).toContain(refusal)
  })
})

const funder = address('CFupopDymBDnia6zh8vRxY6oKJp8WPaKahv4ooFebyEw')
const later = address('9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM')

function fakeRpc(signatures: string[], payers: Record<string, string | null>, failing = false) {
  const rpc = {
    getSignaturesForAddress: vi.fn(() => ({
      send: async () => {
        if (failing) throw new Error('rate limited')
        return signatures.map((signature) => ({ signature }))
      },
    })),
    getTransaction: vi.fn((signature: string) => ({
      send: async () => (payers[signature] === null ? null : { transaction: { message: { accountKeys: [payers[signature]] } } }),
    })),
  }
  return rpc as typeof rpc & Parameters<typeof earliestFunder>[0]
}

describe('earliestFunder', () => {
  it('returns the fee payer of the oldest transaction it can see, not the newest', async () => {
    const rpc = fakeRpc(['newest', 'oldest'], { newest: later, oldest: funder })
    expect(await earliestFunder(rpc, MAIN)).toBe(funder)
    expect(rpc.getSignaturesForAddress).toHaveBeenCalledWith(MAIN, { limit: 1000 })
    expect(rpc.getTransaction).toHaveBeenCalledWith('oldest', { encoding: 'json', maxSupportedTransactionVersion: 1 })
  })

  it('finds no funder when the wallet paid its own oldest transaction or has no history', async () => {
    expect(await earliestFunder(fakeRpc(['oldest'], { oldest: MAIN }), MAIN)).toBeUndefined()
    expect(await earliestFunder(fakeRpc([], {}), MAIN)).toBeUndefined()
  })

  it('fails instead of guessing when the RPC errors or lost the transaction', async () => {
    await expect(earliestFunder(fakeRpc(['oldest'], { oldest: funder }, true), MAIN)).rejects.toThrow('rate limited')
    await expect(earliestFunder(fakeRpc(['oldest'], { oldest: null }), MAIN)).rejects.toThrow('no transaction oldest')
  })
})
