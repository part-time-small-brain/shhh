import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./config.ts', () => ({ ALIAS_RPC_URL: 'https://alias.example', SERVER_URL: 'https://server.example' }))
vi.mock('./rails.ts', () => ({ RAILS: {} }))
const { draftPlan } = await import('./usePlans.ts')

const USDC = 1_000_000n
const DAY = 86_400_000
const session = { terms: async () => ({ minWithdrawal: USDC, fee: (gross: bigint) => gross / 1_000n }) }
const chunksFor = () => [{ amount: 10n * USDC, atMs: 2 * DAY }]
const crowd = { windowMs: 7 * DAY, deposits: Array.from({ length: 1_000 }, () => [String(500n * USDC), Date.now() - DAY]) }

afterEach(() => vi.unstubAllGlobals())

describe('draftPlan', () => {
  it('scores every chunk 0 bits and keeps the reason when one RPC provider serves both sides, whatever the crowd', async () => {
    vi.stubGlobal('fetch', async () => Response.json(crowd))
    const separate = await draftPlan('p1', 'privacy-cash', session, 100n * USDC, chunksFor, true, undefined)
    const shared = await draftPlan('p1', 'privacy-cash', session, 100n * USDC, chunksFor, true, 'one provider')
    expect(separate.bits![0]).toBeGreaterThanOrEqual(7)
    expect(separate.sharedRpc).toBeUndefined()
    expect(shared).toMatchObject({ bits: [0], sharedRpc: 'one provider' })
  })
})
