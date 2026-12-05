import { isAddress } from '@solana/kit'

type Verdict = 'clear' | 'blocked' | 'unknown'

const SANCTIONS_URL = 'https://api.range.org/v1/risk/sanctions/'
const TIMEOUT_MS = 10_000

export async function screen(wallet: string, apiKey: string, fetcher: typeof fetch = fetch): Promise<Verdict> {
  if (!isAddress(wallet)) return 'unknown'
  try {
    const response = await fetcher(`${SANCTIONS_URL}${wallet}?network=solana`, {
      headers: { authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!response.ok) return 'unknown'
    const body = (await response.json()) as { lists_checked?: unknown; is_sanctioned?: unknown; is_token_blacklisted?: unknown }
    if (body.is_sanctioned === true || body.is_token_blacklisted === true) return 'blocked'
    // Range: lists_checked false or is_sanctioned null means the check did not run, not that the wallet is clean
    return body.lists_checked === true && body.is_sanctioned === false && body.is_token_blacklisted === false ? 'clear' : 'unknown'
  } catch {
    return 'unknown'
  }
}
