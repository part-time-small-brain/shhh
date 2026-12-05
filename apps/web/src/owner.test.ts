import { address } from '@solana/kit'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./config.ts', () => ({ OWNER_RPC_URL: 'https://owner.example', SERVER_URL: 'https://server.example' }))
const { screenWallet } = await import('./owner.ts')

const MAIN = address('97rSMQUukMDjA7PYErccyx7ZxbHvSDaeXp2ig5BwSrTf')
const answer = (status: number, body: string) => vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(body, { status }))

describe('screenWallet', () => {
  afterEach(() => vi.restoreAllMocks())

  it('sends the wallet in a POST body, never the URL, and lets a clear wallet through', async () => {
    const fetch = answer(200, '{"verdict":"clear"}')
    expect(await screenWallet(MAIN)).toBeUndefined()
    const [url, init] = fetch.mock.calls[0]!
    expect(String(url)).toBe('https://server.example/screen')
    expect(init?.method).toBe('POST')
    expect(JSON.parse(String(init?.body))).toEqual({ address: MAIN })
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
