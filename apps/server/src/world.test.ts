import { describe, expect, it, vi } from 'vitest'
import { worldApi } from './world.ts'

describe('worldApi', () => {
  it('logs a refused key or rate limit without the key, the account or the request', async () => {
    const log = vi.fn()
    const replies = [403, 429, 200, 400].map((status) => Response.json({}, { status }))
    const world = worldApi('secret', async () => replies.shift()!, log)
    await world.positions('alias')
    await world.order({ userPublicKey: 'alias' })
    await world.positions('alias')
    await world.order({ userPublicKey: 'alias' })
    expect(log.mock.calls).toEqual([
      ['upstream-refused', { host: 'api.world.xyz', status: 403 }],
      ['upstream-refused', { host: 'quote-api.world.xyz', status: 429 }],
    ])
  })
})
