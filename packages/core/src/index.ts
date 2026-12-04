export { aliasMessage, deriveAlias, type WalletMessageSigner } from './alias.ts'
export { assertUnlinked, guardSigner, walletLinks } from './guard.ts'

export type PrivacyLevel = 'fast' | 'balanced' | 'max'
