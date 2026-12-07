import type { AliasSigner } from '@shhh/core'
import type { Address } from '@solana/kit'

export const ACCOUNT_NAMES = ['trading', 'predictions'] as const
export type AccountName = (typeof ACCOUNT_NAMES)[number]
export type Account = { name: AccountName; signer: AliasSigner; other: Address }
