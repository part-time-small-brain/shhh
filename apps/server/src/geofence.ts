// Phoenix's own geoblock (US, CA, UK), countries under comprehensive OFAC sanctions, and Cloudflare's unknown (XX) and Tor (T1)
const BLOCKED = new Set(['US', 'CA', 'GB', 'CU', 'IR', 'KP', 'SY', 'XX', 'T1'])

export function blockedRegion(country: string | string[] | undefined): boolean {
  const code = (Array.isArray(country) ? country[0] : country)?.trim().toUpperCase()
  return !code || BLOCKED.has(code)
}
