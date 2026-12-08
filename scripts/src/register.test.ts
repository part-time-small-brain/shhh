import { describe, expect, it } from 'vitest'
import { PHOENIX_PROGRAM } from '@shhh/sdk'
import { checkBuilt } from './register.ts'

const payer = 'BK2VMgDzSERHFqkQTfAAGVCTpyV36THNzDp7KCN1Ekgg'
const trader = '3HY4tyD9YRMXqX5ykRsJ9gTYUtG3rxv6ZwDfB5KNqZdx'
const onboarder = 'EzkM8YbCkBLaCqX2cdxtMyxfTLpKui3mWQWnhe5w2P4Z'
const system = '11111111111111111111111111111111'

function built(overrides: object = {}, instruction: object = {}) {
  return {
    traderPda: trader,
    traderOnboarder: onboarder,
    txFeePayer: payer,
    maxPositions: 128,
    includeRegisterTrader: true,
    instructions: [
      {
        programId: PHOENIX_PROGRAM,
        data: [1, 2],
        keys: [
          { pubkey: payer, isSigner: true, isWritable: true },
          { pubkey: onboarder, isSigner: true, isWritable: false },
          { pubkey: trader, isSigner: false, isWritable: true },
        ],
        ...instruction,
      },
    ],
    ...overrides,
  }
}

describe('Phoenix register instructions', () => {
  it('keeps only Phoenix instructions signed by the admin and Phoenix onboarder', () => {
    const [ix] = checkBuilt(built(), payer, trader)
    expect(ix?.programAddress).toBe(PHOENIX_PROGRAM)
    expect(ix?.accounts?.map((account) => account.role)).toEqual([3, 2, 1])
  })

  it('refuses anything that could spend the admin or register the wrong trader', () => {
    expect(() => checkBuilt(built({}, { programId: system }), payer, trader)).toThrow(/refusing an instruction/)
    const foreign = { keys: [{ pubkey: system, isSigner: true, isWritable: true }] }
    expect(() => checkBuilt(built({}, foreign), payer, trader)).toThrow(/refusing a signer/)
    expect(() => checkBuilt(built({ traderPda: onboarder }), payer, trader)).toThrow(/expected/)
    expect(() => checkBuilt(built({ txFeePayer: onboarder }), payer, trader)).toThrow(/expected/)
    expect(() => checkBuilt(built({ maxPositions: 7 }), payer, trader)).toThrow(/below/)
  })
})
