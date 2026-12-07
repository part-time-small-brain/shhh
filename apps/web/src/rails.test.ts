import { describe, expect, it, vi } from 'vitest'

const open = vi.fn(async () => ({}))
const adapter = (name: string, link: boolean) => ({ name, hides: { link, amount: false }, open })
vi.mock('./config.ts', () => ({ KEY_BASE_PATH: '/keys', NIMBUS_ASSETS: '', NIMBUS_GATEWAY_TOKEN: '', ORIGIN: 'https://app.example' }))
vi.mock('@shhh/rails', () => ({
  privacyCash: adapter('Privacy Cash', true),
  cloak: adapter('Cloak', true),
  nimbus: () => adapter('Nimbus', true),
  magicBlock: adapter('MagicBlock', false),
}))
const { openRail } = await import('./rails.ts')

describe('openRail', () => {
  it('never opens a rail that hides only amounts, for funding, gas or exits', async () => {
    await expect(openRail('magicblock', {} as never, {} as never)).rejects.toThrow("MagicBlock doesn't hide who pays whom")
    expect(open).not.toHaveBeenCalled()
    await openRail('privacy-cash', {} as never, {} as never)
    expect(open).toHaveBeenCalledWith({}, { keyBasePath: '/keys', origin: 'https://app.example' })
  })
})
