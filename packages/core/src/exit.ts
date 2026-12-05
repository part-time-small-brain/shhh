import type { Address } from '@solana/kit'
import { walletLinks } from './guard.ts'

export type ExitLinks = { main: Address; alias: Address; mainFunder?: Address | undefined; seen: readonly Address[] }

export async function exitRefusal(destination: Address, links: ExitLinks): Promise<string | undefined> {
  const reach = async (owner: Address | undefined): Promise<Address[]> => (owner ? walletLinks(owner) : [])
  if ((await reach(links.main)).includes(destination)) return 'that is your main wallet'
  if ((await reach(links.mainFunder)).includes(destination)) return 'that wallet funded your main wallet'
  if ((await reach(links.alias)).includes(destination)) return 'that is your private account'
  for (const seen of links.seen) if ((await reach(seen)).includes(destination)) return 'that address was used in this session'
  return undefined
}
