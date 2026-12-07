import { describe, expect, it } from 'vitest'
import { blockedRegion, WORLD_BLOCKED } from './geofence.ts'

describe('blockedRegion', () => {
  it.each(['US', 'ca', ' GB ', 'IR', 'KP', 'CU', 'SY', 'ru', 'BY', 'XX', 'T1', '', undefined, 'FR, US', ['FR', 'US'], 'DEU'])('blocks %j', (country) => {
    expect(blockedRegion(country)).toBe(true)
  })

  it.each(['DE', 'in', 'SG', 'UA', ['FR']])('allows %j', (country) => {
    expect(blockedRegion(country)).toBe(false)
  })
})

describe('blockedRegion for World', () => {
  const WORLD_TERMS = [
    'US', 'AU', 'BY', 'BE', 'BI', 'CF', 'CU', 'CD', 'ET', 'FR', 'DE', 'IR', 'IQ', 'IT', 'JP', 'LB', 'LY', 'MM',
    'NL', 'NI', 'KP', 'PL', 'RU', 'SG', 'SO', 'SS', 'SD', 'SY', 'TW', 'TH', 'GB', 'UM', 'VE', 'YE', 'ZW',
  ]

  it.each(WORLD_TERMS)("blocks %s from World's restricted countries", (country) => {
    expect(blockedRegion(country, WORLD_BLOCKED)).toBe(true)
  })

  it.each(['PR', 'GU', 'VI', 'AS', 'MP', 'IN'])('blocks %s, which Cloudflare reports apart from the US, or where World refuses access itself', (country) => {
    expect(blockedRegion(country, WORLD_BLOCKED)).toBe(true)
  })

  it.each(['CA', 'XX', 'T1', undefined])('keeps blocking what every route blocks: %j', (country) => {
    expect(blockedRegion(country, WORLD_BLOCKED)).toBe(true)
  })

  it.each(['BR', 'UA', 'ES', 'KE'])('allows %s', (country) => {
    expect(blockedRegion(country, WORLD_BLOCKED)).toBe(false)
  })
})
