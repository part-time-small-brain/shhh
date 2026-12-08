import type { Chunk, RailTerms } from '@shhh/core'
import type { Address } from '@solana/kit'
import type { Connection, VersionedTransaction } from '@solana/web3.js'
import type { RailId } from './meta.ts'

export interface RailOwner {
  address: Address
  signMessage(message: Uint8Array): Promise<Uint8Array>
  signTransaction(transaction: VersionedTransaction): Promise<VersionedTransaction>
  signWireTransaction?(transaction: Uint8Array): Promise<Uint8Array>
}

export type RailToken = 'USDC' | 'SOL'

export interface RailOptions {
  connections: { owner: Connection; recipient: Connection }
  keyBasePath: string
  keepOut: readonly Address[]
  origin: string
  plan: string
  token: RailToken
}

export interface Signed {
  signature: string
  lastValidBlockHeight: number
}

export interface Route {
  to: Address
  chunks: readonly Chunk[]
}

export interface RailSession {
  terms(): Promise<RailTerms>
  balance(): Promise<bigint>
  // firstTry: no deposit was ever attempted under this plan, so its note key owns no notes
  deposit(amount: bigint, onSigned: (signed: Signed) => Promise<void>, route?: Route, firstTry?: boolean): Promise<string>
  withdrawTo(to: Address, amount: bigint): Promise<string>
  arrived?(to: Address, deposit: string): Promise<{ amount: bigint; tx: string | undefined }>
}

export interface RailAdapter {
  id: RailId
  name: string
  hides: { link: boolean; amount: boolean }
  terms(rpc: Connection, token: RailToken): Promise<RailTerms>
  open(owner: RailOwner, options: RailOptions): Promise<RailSession>
}

export class RailError extends Error {
  constructor(
    readonly outcome: 'refused' | 'failed' | 'unknown',
    message: string,
    readonly tx?: string,
  ) {
    super(message)
  }
}

export class ReloadNeeded extends RailError {
  constructor(message: string) {
    super('failed', message)
  }
}
