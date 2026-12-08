import type { PrivacyLevel } from '@shhh/core'
import { MAGICBLOCK_LEVELS, type RailId } from '@shhh/rails'
import { relayerCreatesAccount } from './plans.ts'

export const SHARED_EXIT_RPC = 'One network provider serves the fresh wallet and another of your accounts, so it can link them.'
const SHHH_SEES = 'shhh sees your private account and your IP address, never your wallet. We log neither.'

export const EXIT_FACTS: Record<RailId, string[]> = {
  'privacy-cash': ['Privacy Cash sees your private account, the fresh wallet and your IP address.', SHHH_SEES],
  cloak: [
    'Cloak and its screening provider know which fresh wallet is yours. Cloak sees your IP address.',
    "Few people use Cloak, and one on-chain field we can't read may name your private account.",
    SHHH_SEES,
  ],
  nimbus: [
    'Your first Nimbus exit publicly marks your private account as a Nimbus user, for good.',
    'Nimbus and its screeners know which fresh wallet is yours. Nimbus sees your IP address. Few people use it.',
    'All your Nimbus exits share one balance. The first needs about 0.003 SOL.',
    SHHH_SEES,
  ],
  magicblock: [
    'The payments add up to what you send minus 0.1%, so anyone can match them.',
    "MagicBlock sees your private account, the fresh wallet, the amount and your IP address. We can't check where it sends the money.",
    'Each exit costs 0.00453928 SOL and needs 0.0055 SOL to start, so expect the SOL step every time.',
    SHHH_SEES,
  ],
}

export const FUND_SEES: Record<RailId, { everyone: string; rail: string }> = {
  'privacy-cash': {
    everyone: 'Your deposit and the payments out. No transaction names both accounts, but amounts and timing can give hints.',
    rail: 'Both sides and your IP address.',
  },
  cloak: {
    everyone: "Your deposit and the payment out. One field we can't read may name your wallet.",
    rail: 'Both sides and your IP address. Its screening provider gets both addresses.',
  },
  nimbus: {
    everyone: 'A one-time registration of your wallet, your deposit and the payments out. No transaction names both accounts, but amounts and timing can give hints.',
    rail: 'Both sides and your IP address. Its screeners check both. All your Nimbus plans share one balance.',
  },
  magicblock: {
    everyone: 'Your deposit and the payments out. No transaction names both accounts, but the amounts match.',
    rail: "Both sides, the amount and your IP address. We can't check where it sends the money.",
  },
}

export const FUND_APPROVALS: Record<RailId, string> = {
  'privacy-cash': 'Your wallet asks 3 times. Keep this tab open until the last payment.',
  cloak: 'Your wallet asks at least 5 times, the last a few minutes in. Keep this tab open.',
  nimbus: 'Your wallet asks 3 or 4 times and must sign version 1 transactions. Keep this tab open until the last payment.',
  magicblock: 'Your wallet asks once. You can close this tab afterwards.',
}

export const gasScore = (sharedRpc: string | undefined) => sharedRpc ?? 'Right away, anyone can match the two by timing. Waiting makes that harder.'

export const exitNote = (rail: RailId, openPlans: readonly (RailId | undefined)[]) =>
  relayerCreatesAccount(rail, openPlans) ? "Creates the fresh wallet's USDC account" : 'Fresh wallet needs a USDC account'

export const TRADE_OFF: Record<RailId, string> = {
  'privacy-cash': 'Biggest crowd',
  cloak: 'Cloak learns the link, tiny crowd',
  nimbus: 'Nimbus learns the link, small crowd',
  magicblock: 'Amounts match, MagicBlock learns the link',
}

export const UNAVAILABLE: Partial<Record<RailId, string>> = { nimbus: "Not available yet" }

export const LEVELS: { level: PrivacyLevel; label: string; spacing: string }[] = [
  { level: 'max', label: 'Quietly', spacing: '5 payments over 2.5 to 7.5 hours' },
  { level: 'fast', label: 'Quickly', spacing: '1 payment in 1 to 3 minutes' },
]

const span = (ms: number) => (ms < 7_200_000 ? `${ms / 60_000} minutes` : `${ms / 3_600_000} hours`)

export function spacing(rail: RailId, level: PrivacyLevel): string | undefined {
  if (rail !== 'magicblock') return LEVELS.find((option) => option.level === level)?.spacing
  const { split, minDelayMs, maxDelayMs } = MAGICBLOCK_LEVELS[level]
  return `${split} equal payments, ${span(minDelayMs)} to ${span(maxDelayMs)} after you send`
}
