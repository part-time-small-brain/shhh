import { describe, expect, it, vi } from 'vitest'
import { tvlReader } from './tvl.ts'

const PROTOCOLS = {
  protocols: [
    { id: 'privacy-cash', pools: [{ asset: 'SOL', usd: 9 }, { asset: 'USDC', usd: 487_686.1 }] },
    { id: 'umbra', pools: [{ asset: 'USDC', usd: 28_030 }, { asset: 'USDC (V2)', usd: 91_433 }] },
    { id: 'cloak', pools: [{ asset: 'USDC', usd: null }] },
  ],
}

describe('tvlReader', () => {
  it("reads only each rail's own USDC pool and leaves out what it can't read", async () => {
    expect(await tvlReader(async () => Response.json(PROTOCOLS))()).toEqual({ 'privacy-cash': 487_686.1, nimbus: 91_433 })
  })

  it('asks upstream once per 10 minutes, and a minute after a failure however many visitors look', async () => {
    const request = vi.fn(async () => Response.json(PROTOCOLS)).mockRejectedValueOnce(new Error('down'))
    let time = 0
    const tvl = tvlReader(request, () => time)
    await expect(tvl()).rejects.toThrow('down')
    await expect(tvl()).rejects.toThrow('down')
    expect(request).toHaveBeenCalledTimes(1)
    time = 60_000
    await Promise.all([tvl(), tvl()])
    expect(request).toHaveBeenCalledTimes(2)
    time = 660_000
    await tvl()
    expect(request).toHaveBeenCalledTimes(3)
  })
})
