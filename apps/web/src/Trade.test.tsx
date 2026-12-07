import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('./config.ts', () => ({ ALIAS_RPC_URL: 'https://alias.example', SERVER_URL: 'https://server.example', SLIPPAGE_BPS: 100n }))
const { Trade } = await import('./Trade.tsx')

const waiting = (pollError: string, blocked: boolean) =>
  renderToStaticMarkup(<Trade pool={{ live: undefined, pollError, blocked } as never} alias={undefined} onConnect={() => {}} onPortfolio={() => {}} />)

describe('Trade before the pool loads', () => {
  it('says trading is not available in a geofenced region instead of promising to retry', () => {
    const html = waiting('Phoenix accounts unavailable: Error: not available in your region', true)
    expect(html).toContain('Trading isn&#x27;t available where you are.')
    expect(html).not.toContain('Trying again')
  })

  it('still says it retries when the market is only unreachable', () => {
    expect(waiting('Phoenix accounts unavailable: Error: upstream unavailable', false)).toContain('Trying again')
  })
})
