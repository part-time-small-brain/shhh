// XX and T1 are Cloudflare's unknown and Tor
const BLOCKED = new Set(['US', 'CA', 'GB', 'CU', 'IR', 'KP', 'SY', 'RU', 'BY', 'XX', 'T1'])

export function blockedRegion(country: string | string[] | undefined): boolean {
  const code = (Array.isArray(country) ? country.join(',') : country)?.trim().toUpperCase() ?? ''
  return !/^[A-Z][A-Z0-9]$/.test(code) || BLOCKED.has(code)
}
