import { describe, expect, it } from 'vitest'
import { blockedRegion } from './geofence.ts'

describe('blockedRegion', () => {
  it.each(['US', 'ca', ' GB ', 'IR', 'KP', 'CU', 'SY', 'ru', 'BY', 'XX', 'T1', '', undefined, 'FR, US', ['FR', 'US'], 'DEU'])('blocks %j', (country) => {
    expect(blockedRegion(country)).toBe(true)
  })

  it.each(['DE', 'in', 'SG', 'UA', ['FR']])('allows %j', (country) => {
    expect(blockedRegion(country)).toBe(false)
  })
})
