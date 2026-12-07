import { type Address, getAddressEncoder, isOffCurveAddress } from '@solana/kit'
import { sameBytes, TOKEN_PROGRAM, USDC_MINT, walletLinks } from './guard.ts'
import { sanctionsRefusal } from './sanctioned.ts'

type ExitLinks = { main: Address; alias: Address; otherAlias?: Address | undefined; mainFunder?: Address | undefined; seen: readonly Address[] }
type AccountBytes = { owner: Address; data: Uint8Array }

export async function exitRefusal(destination: Address, links: ExitLinks): Promise<string | undefined> {
  const sanctioned = sanctionsRefusal([destination])
  if (sanctioned) return sanctioned
  const reach = async (owner: Address | undefined): Promise<Address[]> => (owner ? walletLinks(owner) : [])
  if ((await reach(links.main)).includes(destination)) return 'that is your main wallet'
  if ((await reach(links.mainFunder)).includes(destination)) return 'that wallet funded your main wallet'
  if ((await reach(links.alias)).includes(destination)) return 'that is your private account'
  if ((await reach(links.otherAlias)).includes(destination)) return 'that is your other private account: an exit there links the two'
  for (const seen of links.seen) if ((await reach(seen)).includes(destination)) return 'that address was used in this session'
  return undefined
}

export function usdcAccountRefusal(
  wallet: Address,
  accounts: { wallet: AccountBytes | null; usdc: AccountBytes | null },
  relayerCreates = false,
): string | undefined {
  if (accounts.wallet?.owner === TOKEN_PROGRAM) return 'that is a token account: paste the wallet address, not its USDC account'
  if (isOffCurveAddress(wallet)) return 'that address is a program account, not a wallet: USDC sent there cannot be recovered'
  const usdc = accounts.usdc
  if (!usdc && relayerCreates) return undefined
  if (usdc?.owner !== TOKEN_PROGRAM) {
    return 'that wallet has no USDC account yet: create one from that wallet first (any wallet app does it on receive)'
  }
  const { encode } = getAddressEncoder()
  const usable =
    usdc.data[108] === 1 && sameBytes(usdc.data.subarray(0, 32), encode(USDC_MINT)) && sameBytes(usdc.data.subarray(32, 64), encode(wallet))
  return usable ? undefined : "that wallet's USDC account is frozen or not its own: exit to another wallet"
}
