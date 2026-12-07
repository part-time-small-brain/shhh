import { describe, expect, it, vi } from 'vitest'

vi.mock('./config.ts', () => ({ ALIAS_RPC_URL: 'https://alias.example', SERVER_URL: 'https://server.example', NIMBUS_GATEWAY_TOKEN: undefined }))
vi.mock('./rails.ts', () => ({ RAILS: {} }))
const { bps, railFee } = await import('./Fees.tsx')

describe('railFee', () => {
  it('splits a rate plus a fixed part, the way Privacy Cash charges each payment', () => {
    expect(railFee({ minWithdrawal: 1n, fee: (gross) => (gross * 35n) / 10_000n + 412_345n })).toBe('0.35% + $0.412345')
  })

  it('shows a rate alone when there is no fixed part', () => {
    expect(railFee({ minWithdrawal: 1n, fee: (gross) => gross - (gross * 1_000n) / 1_001n })).toBe('0.1%')
  })
})

describe('bps', () => {
  it('keeps fractions of a basis point', () => {
    expect(bps(5)).toBe('0.05%')
    expect(bps(500n)).toBe('5%')
  })
})
