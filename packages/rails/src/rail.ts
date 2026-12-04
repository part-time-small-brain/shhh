import type { Chunk, RailTerms } from '@nameless/core'
import type { Address } from '@solana/kit'
import type { Connection, VersionedTransaction } from '@solana/web3.js'

export interface RailOwner {
  address: Address
  signMessage(message: Uint8Array): Promise<Uint8Array>
  signTransaction(transaction: VersionedTransaction): Promise<VersionedTransaction>
}

export interface RailOptions {
  connections: { owner: Connection; recipient: Connection }
  keyBasePath: string
  keepOut: readonly Address[]
}

export interface RailSession {
  terms(): Promise<RailTerms>
  balance(): Promise<bigint>
  deposit(amount: bigint): Promise<string>
  withdrawTo(to: Address, chunk: Pick<Chunk, 'amount' | 'gross'>): Promise<string>
}

export interface RailAdapter {
  id: string
  hides: { link: boolean; amount: boolean }
  open(owner: RailOwner, options: RailOptions): Promise<RailSession>
}

export type RailOutcome = 'refused' | 'failed' | 'unknown'

export class RailError extends Error {
  constructor(
    readonly outcome: RailOutcome,
    message: string,
  ) {
    super(message)
  }
}
