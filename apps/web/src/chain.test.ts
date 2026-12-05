import { address } from '@solana/kit'
import { describe, expect, it, vi } from 'vitest'

vi.mock('./config.ts', () => ({ ALIAS_RPC_URL: 'https://alias.example', SERVER_URL: 'https://server.example' }))
const { lookupTables } = await import('./chain.ts')

describe('lookupTables', () => {
  it("refuses any table but the rail's before asking the RPC, so a lying RPC can't vouch for one", async () => {
    const fetch = vi.spyOn(globalThis, 'fetch')
    const other = address('So11111111111111111111111111111111111111112')
    await expect(lookupTables([address('HEN49U2ySJ85Vc78qprSW9y6mFDhs1NczRxyppNHjofe'), other])).rejects.toThrow("rail's lookup table")
    expect(fetch).not.toHaveBeenCalled()
  })
})
