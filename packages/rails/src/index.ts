export type Token = 'USDC' | 'SOL'

export interface RailSession {
  deposit(req: { token: Token; amount: bigint }): Promise<string>
  withdrawTo(req: { token: Token; amount: bigint; to: string }): Promise<string>
  balance(): Promise<Partial<Record<Token, bigint>>>
}

export interface RailAdapter {
  id: string
  open(signer: { address: string; signMessage(msg: Uint8Array): Promise<Uint8Array> }): Promise<RailSession>
}
