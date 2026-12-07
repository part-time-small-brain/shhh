import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('./config.ts', () => ({ ALIAS_RPC_URL: 'https://alias.example', SERVER_URL: 'https://server.example' }))
const { Predictions } = await import('./Predictions.tsx')

const page = (sponsor: string | undefined) =>
  renderToStaticMarkup(<Predictions alias={undefined} sponsor={sponsor as never} visible={false} onConnect={() => {}} onPortfolio={() => {}} />)

describe('Predictions', () => {
  it('lets a blocked region look at markets but offers no way in to bet', () => {
    const blocked = page(undefined)
    expect(blocked).toContain('Betting isn&#x27;t available where you are.')
    expect(blocked).not.toContain('Connect a wallet')
    expect(page('11111111111111111111111111111111')).toContain('Connect a wallet to see your bets.')
  })
})
