import { afterEach, describe, expect, it, vi } from 'vitest'
import { restoreTheme } from './theme.ts'

function saved(getItem: () => string | null) {
  const dataset: { theme?: string } = {}
  vi.stubGlobal('localStorage', { getItem })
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
})
