import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./Trade.tsx', () => ({ Trade: () => <i data-screen="trade" /> }))
vi.mock('./Predictions.tsx', () => ({ Predictions: () => <i data-screen="predict" /> }))
vi.mock('./PredictionsTerms.tsx', () => ({ PredictionsOff: () => <i data-screen="predict" />, PredictionsTerms: () => null }))
vi.mock('./Portfolio.tsx', () => ({ Portfolio: () => <i data-screen="portfolio" /> }))
vi.mock('./Connect.tsx', () => ({ Connect: () => null }))
vi.mock('./AccountMenu.tsx', () => ({ AccountMenu: () => null }))
vi.mock('./landing/Welcome.tsx', () => ({ Welcome: () => null }))
vi.mock('./landing/portrait.ts', () => ({ loadPortrait: async () => {} }))
vi.mock('./usePool.ts', () => ({ usePool: () => ({}) }))
vi.mock('./chain.ts', () => ({ runningSponsor: async () => undefined }))
vi.mock('./plans.ts', () => ({ refreshEvery: () => () => {} }))
vi.mock('./session.ts', () => ({ hasKeptSession: () => false, restoreSession: async () => undefined }))
vi.mock('./theme.ts', () => ({ useDark: () => [true, () => {}] }))
const { App } = await import('./App.tsx')

afterEach(() => vi.unstubAllGlobals())

function at(pathname: string) {
  vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: () => {} })
  vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { pathname, origin: 'http://localhost:5173' }, scrollTo: () => {} }))
  return renderToStaticMarkup(<App />)
}

describe('App', () => {
  it.each([
    ['/app/', 'Trade'],
    ['/app/trade', 'Trade'],
    ['/app/predict', 'Predict'],
    ['/app/portfolio', 'Portfolio'],
  ])('renders every screen at %s and only shows %s, so changing the path never unmounts a running plan', (path, shown) => {
    const html = at(path)
    expect(html).toContain('data-screen="trade"')
    expect(html).toContain('data-screen="predict"')
    expect(html).toContain(`aria-current="page">${shown}<`)
    for (const [screen, name] of [['trade', 'Trade'], ['predict', 'Predict']]) {
      const hidden = html.match(new RegExp(`<div( hidden="")?><i data-screen="${screen}"`))?.[1] !== undefined
      expect(hidden, screen).toBe(name !== shown)
    }
  })

  it('plays the way in on arrival, but not after a refresh or Disconnect', () => {
    const opened = (type: string) => {
      vi.stubGlobal('performance', { getEntriesByType: () => [{ type }] })
      return at('/app/')
    }
    expect(opened('navigate')).toContain('arrival')
    expect(opened('reload')).not.toContain('arrival')
  })

  it('asks to connect at /portfolio without a session instead of showing an empty page', () => {
    expect(at('/app/portfolio')).toContain('Connect your wallet to see your portfolio.')
  })
})
