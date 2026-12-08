import { afterEach, describe, expect, it, vi } from 'vitest'
import { knownSignatures } from './knownSignatures.ts'

afterEach(() => vi.unstubAllGlobals())

describe('knownSignatures', () => {
  it('remembers several wallets, and asks again rather than breaking on blocked or damaged storage', () => {
    let stored: string | null = null
    vi.stubGlobal('localStorage', { getItem: () => stored, setItem: (_: string, value: string) => (stored = value) })
    knownSignatures.add('a')
    knownSignatures.add('b')
    expect(['a', 'b', 'c'].map(knownSignatures.has)).toEqual([true, true, false])
    for (const damaged of ['{', '"a"', '{"a":1}']) {
      stored = damaged
      expect(knownSignatures.has('a')).toBe(false)
    }
    vi.stubGlobal('localStorage', undefined)
    expect(() => knownSignatures.add('a')).not.toThrow()
    expect(knownSignatures.has('a')).toBe(false)
  })
})
