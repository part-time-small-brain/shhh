import { afterEach, describe, expect, it, vi } from 'vitest'
import config from '../vite.config.ts'

const build = () => config({ command: 'build', mode: 'production' })

describe('the build', () => {
  afterEach(() => vi.unstubAllEnvs())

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
