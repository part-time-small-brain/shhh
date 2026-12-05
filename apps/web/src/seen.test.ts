import { POOL_PROGRAM, USDC_MINT } from '@nameless/sdk'
import { type Address, address } from '@solana/kit'
import { describe, expect, it } from 'vitest'
import { history, type SeenTx, summarize, touching } from './seen.ts'

const PRIVACY_CASH = address('9fhQBbumKEFuXtMBDw8AaQyAjCorLGJQiS3skWZdQyQD')
const MAIN = address('97rSMQUukMDjA7PYErccyx7ZxbHvSDaeXp2ig5BwSrTf')
const ALIAS = address('9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM')
const RELAYER = address('CFupopDymBDnia6zh8vRxY6oKJp8WPaKahv4ooFebyEw')

type Fake = { keys: Address[]; loaded?: Address[]; program: Address; usdc?: [Address, string, string][]; lamports?: [number, number] }

function rpcWith(owner: Address, txs: Fake[]) {
  const send = <T>(value: T) => ({ send: async () => value })
  return {
    getSignaturesForAddress: (asked: Address) => {
      expect(asked).toBe(owner)
      return send(txs.map((_, i) => ({ signature: `sig${i}` })))
    },
    getTransaction: (signature: string) => {
      const tx = txs[Number(signature.slice(3))]!
      const balances = (pick: 1 | 2) =>
        (tx.usdc ?? []).map(([balanceOwner, ...amounts]) => ({ owner: balanceOwner, mint: USDC_MINT, uiTokenAmount: { amount: amounts[pick - 1] } }))
      const at = tx.keys.indexOf(owner)
      const pre = tx.keys.map(() => 0)
      const post = tx.keys.map(() => 0)
      if (at >= 0 && tx.lamports) [pre[at], post[at]] = tx.lamports
      return send({
        blockTime: 1_700_000_000n,
        transaction: { message: { accountKeys: tx.keys, instructions: [{ programIdIndex: [...tx.keys, ...(tx.loaded ?? [])].indexOf(tx.program) }] } },
        meta: { loadedAddresses: { writable: tx.loaded ?? [], readonly: [] }, preTokenBalances: balances(1), postTokenBalances: balances(2), preBalances: pre, postBalances: post },
      })
    },
  } as never
}

describe('what the chain sees', () => {
  it('finds the main wallet even when it is loaded only through a lookup table', async () => {
    const seen = await history(rpcWith(ALIAS, [{ keys: [RELAYER, ALIAS, PRIVACY_CASH], loaded: [MAIN], program: PRIVACY_CASH }]), ALIAS)
    expect(touching(seen, [MAIN])).toHaveLength(1)
    expect(touching(seen, [address('So11111111111111111111111111111111111111112')])).toHaveLength(0)
  })

  it("counts only the owner's own USDC, not other parties in the same transaction", async () => {
    const [tx] = await history(
      rpcWith(ALIAS, [{ keys: [RELAYER, ALIAS, PRIVACY_CASH], program: PRIVACY_CASH, usdc: [[RELAYER, '900000000', '0'], [ALIAS, '0', '400000000']] }]),
      ALIAS,
    )
    expect(tx!.usdc).toBe(400_000_000n)
    expect(summarize(tx!)).toBe('Received $400.00 from Privacy Cash')
  })

  it.each<[string, Partial<SeenTx>, string]>([
    ['the wallet deposit', { programs: [PRIVACY_CASH], usdc: -1_000_000_000n }, 'Deposited $1,000.00 into Privacy Cash'],
    ['SOL gas arriving', { programs: [PRIVACY_CASH], lamports: 10_000_000n }, 'Received 0.01 SOL from Privacy Cash'],
    ['the wallet SOL deposit', { programs: [PRIVACY_CASH], lamports: -30_005_000n }, 'Deposited 0.030005 SOL into Privacy Cash'],
    ['a pool deposit', { programs: [POOL_PROGRAM], usdc: -400_000_000n }, 'Deposited $400.00 into the nameless pool'],
    ['a pool withdrawal', { programs: [POOL_PROGRAM], usdc: 380_000_000n }, 'Withdrew $380.00 from the nameless pool'],
    ['a trade', { programs: [POOL_PROGRAM] }, 'Traded or updated its nameless pool account'],
  ])('describes %s in the direction the chain shows', (_, fields, line) => {
    expect(summarize({ signature: 's', at: 0, keys: [], programs: [], usdc: 0n, lamports: 0n, ...fields })).toBe(line)
  })
})
