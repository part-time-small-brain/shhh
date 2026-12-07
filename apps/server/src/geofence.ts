// XX and T1 are Cloudflare's unknown and Tor
const BLOCKED = new Set(['US', 'CA', 'GB', 'CU', 'IR', 'KP', 'SY', 'RU', 'BY', 'XX', 'T1'])
export const WORLD_BLOCKED = new Set([
  'AU', 'BE', 'BI', 'CF', 'CD', 'ET', 'FR', 'DE', 'IQ', 'IT', 'JP', 'LB', 'LY', 'MM', 'NL', 'NI',
  'PL', 'SG', 'SO', 'SS', 'SD', 'TW', 'TH', 'UM', 'VE', 'YE', 'ZW',
  'PR', 'GU', 'VI', 'AS', 'MP',
  'IN',
])

export function blockedRegion(country: string | string[] | undefined, also: ReadonlySet<string> = new Set()): boolean {
  const code = (Array.isArray(country) ? country.join(',') : country)?.trim().toUpperCase() ?? ''
  return !/^[A-Z][A-Z0-9]$/.test(code) || BLOCKED.has(code) || also.has(code)
}
