import { describe, expect, it } from 'vitest'
import vectors from '../../../testdata/vectors.json' with { type: 'json' }
import { POOL_ERRORS, POOL_SEED, USER_SEED } from './index.ts'

describe('sdk matches testdata/vectors.json', () => {
  it('seeds', () => {
    expect(vectors.seeds.pool[0]).toBe(POOL_SEED)
    expect(vectors.seeds.user[0]).toBe(USER_SEED)
  })

  it('error codes', () => {
    for (const [name, code] of Object.entries(vectors.errors)) {
      expect(POOL_ERRORS[code as keyof typeof POOL_ERRORS]).toBe(name)
    }
  })
})
