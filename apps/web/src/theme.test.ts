import { afterEach, describe, expect, it, vi } from 'vitest'
import { restoreTheme } from './theme.ts'

function saved(getItem: () => string | null, hash = '') {
  const dataset: { theme?: string } = {}
  vi.stubGlobal('localStorage', { getItem, setItem: () => {} })
  vi.stubGlobal('window', { location: { hash, pathname: '/' }, history: { replaceState: () => {} } })
  vi.stubGlobal('document', { documentElement: { dataset } })
  restoreTheme()
  return dataset.theme
}

describe('restoreTheme', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('restores a saved choice and leaves the system theme alone for junk or blocked storage', () => {
    expect(saved(() => 'dark')).toBe('dark')
    expect(saved(() => 'javascript:')).toBeUndefined()
    expect(
      saved(() => {
        throw new Error('storage blocked')
      }),
    ).toBeUndefined()
  })

  it('takes the theme the landing page hands over ahead of an older choice, and no other hash', () => {
    expect(saved(() => 'dark', '#light')).toBe('light')
    expect(saved(() => 'dark', '#javascript:')).toBe('dark')
  })
})
