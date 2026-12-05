const env = import.meta.env

function required(name: string, value: string | undefined): string {
  if (!value) throw new Error(`set ${name} in apps/web/.env.local`)
  return value
}

export const SERVER_URL = env.VITE_SERVER_URL ?? 'http://localhost:8787'

export function sameProvider(a: string, b: string): boolean {
  const domain = (url: string) => new URL(url).hostname.split('.').slice(-2).join('.')
  return domain(a) === domain(b)
}
export const ALIAS_RPC_URL = required('VITE_ALIAS_RPC_URL', env.VITE_ALIAS_RPC_URL)
export const OWNER_RPC_URL = required('VITE_OWNER_RPC_URL', env.VITE_OWNER_RPC_URL)
export const EXIT_RPC_URL: string | undefined = env.VITE_EXIT_RPC_URL
export const NIMBUS_GATEWAY_TOKEN: string | undefined = env.VITE_NIMBUS_GATEWAY_TOKEN || undefined
export const ORIGIN = window.location.origin
export const KEY_BASE_PATH = new URL(`${env.BASE_URL}circuit2/transaction2`, ORIGIN).href
export const NIMBUS_ASSETS = `${env.BASE_URL}nimbus/`
export const SLIPPAGE_BPS = 100n
