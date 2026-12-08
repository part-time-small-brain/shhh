import type { PrivacyLevel } from '@shhh/core'
import { MAGICBLOCK_LEVELS, type RailId } from '@shhh/rails'
import { relayerCreatesAccount } from './plans.ts'

export const SHARED_EXIT_RPC = 'One network provider serves the fresh wallet and another of your accounts, so it can link them.'
export const FUND_APPROVALS: Record<RailId, string> = {
  'privacy-cash': 'Your wallet asks 3 times. Closing this tab pauses the payments until you come back.',
  cloak: 'Your wallet asks at least 5 times, the last a few minutes in. Closing this tab pauses the payments until you come back.',
  nimbus: 'Your wallet asks 3 or 4 times and must sign version 1 transactions. Closing this tab pauses the payments until you come back.',
  magicblock: 'Your wallet asks once. You can close this tab afterwards.',
}

export const exitNote = (rail: RailId, openPlans: readonly (RailId | undefined)[]) =>
  relayerCreatesAccount(rail, openPlans) ? "Creates the fresh wallet's USDC account" : 'Fresh wallet needs a USDC account'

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
