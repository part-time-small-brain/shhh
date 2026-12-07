import { afterEach, describe, expect, it, vi } from 'vitest'
import config from '../vite.config.ts'

const build = () => config({ command: 'build', mode: 'production' })

describe('the build', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('fails without VITE_APP_URL, so no build serves the app on the landing origin', () => {
    vi.stubEnv('VITE_APP_URL', '')
    expect(build).toThrow('VITE_APP_URL')
  })

  it('lets the dev server run without VITE_APP_URL', () => {
    vi.stubEnv('VITE_APP_URL', '')
    expect(() => config({ command: 'serve', mode: 'development' })).not.toThrow()
  })

  it.each(['https://app.shhh.markets/', 'https://app.shhh.markets/app', 'app.shhh.markets', 'https://app.shhh.markets:443'])(
    'fails on VITE_APP_URL %s',
    (url) => {
      vi.stubEnv('VITE_APP_URL', url)
      expect(build).toThrow('VITE_APP_URL')
    },
  )

  it('takes the app origin', () => {
    vi.stubEnv('VITE_APP_URL', 'https://app.shhh.markets')
    expect(build).not.toThrow()
  })
})
