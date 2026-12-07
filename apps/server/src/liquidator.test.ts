import { type PhoenixAccounts, poolKeys, type UserAccount, userAccount } from '@nameless/sdk'
import { type Address, address, createNoopSigner, getAddressEncoder, getBase16Encoder, type Instruction } from '@solana/kit'
import { describe, expect, it } from 'vitest'
import vectors from '../../../testdata/vectors.json' with { type: 'json' }
import { type Chain, tick } from './liquidator.ts'

const SOL_BOOK = address('71Si24E4uc3oCaPbPZTozC1ptSNNqygjjebxSmErSsC2')
const liquidator = createNoopSigner(address('CFupopDymBDnia6zh8vRxY6oKJp8WPaKahv4ooFebyEw'))
const phoenix: PhoenixAccounts = {
  globalVault: address('csZXgw2G58hbiWc9ndxaxrQVYVvqdXgQzYLuznEzHJu'),
  perpAssetMap: address('2nHGAaEw3D5dd4hVueaUNoygkQFmoeKqRQWnSPqSMFUC'),
  withdrawQueue: address('3c3NTwpg7yW91FxijkHBXwVH1xUifun3Z8TC5eW5Si3K'),
  globalTraderIndex: [address('HCrPXLByGqRh2szQi3gj7oRdRVBNi1gccAyn4CQCT3HK')],
  activeTraderBuffer: [address('2U32rSzzrQS3eVmGHsnbw5kcqKF3wQXpHGd3hMq5YJok')],
}

function poolWithSol(): Uint8Array {
  const data = new Uint8Array(vectors.accounts.Pool.size)
  data.set(getBase16Encoder().encode(vectors.accounts.Pool.discriminator))
  const markets = 136
  data.set(new TextEncoder().encode('SOL'), markets)
  data.set(getAddressEncoder().encode(SOL_BOOK), markets + 8)
  return data
}

const position = (marketIndex: number, baseLots: bigint) => ({
  marketIndex,
  baseLots,
  virtualQuoteLots: 0n,
  fundingSnapshot: 0n,
})
const user = (owner: Address, positions: UserAccount['positions']): UserAccount => ({
  version: 1,
  setupPending: false,
  owner,
  collateral: 0n,
  positions,
})
const notLiquidatable = { InstructionError: [0, { Custom: 6003n }] }

type Outcome = (instruction: Instruction) => { err: unknown; poolAfter?: Uint8Array }

function fakeChain(outcome: Outcome, failSend: (instruction: Instruction) => boolean) {
  const sent: Instruction[][] = []
  const pool = poolWithSol()
  const chain: Chain = {
    pool: async () => pool,
    simulate: async ([instruction]) => {
      const result = outcome(instruction as Instruction)
      return { err: result.err, poolAfter: result.poolAfter ?? pool }
    },
    send: async (instructions) => {
      if (failSend(instructions[0] as Instruction)) throw new Error('blockhash expired')
      sent.push(instructions)
      return 'sig'
    },
  }
  return { chain, sent }
}

const isReconcile = (instruction: Instruction) =>
  Buffer.from(instruction.data ?? []).toString('hex') === vectors.discriminators.reconcile

async function run(users: Map<Address, UserAccount>, outcome: Outcome, failSend = (_: Instruction) => false) {
  const { chain, sent } = fakeChain(outcome, failSend)
  const logs: [string, Record<string, unknown>][] = []
  await tick(chain, {
    signer: liquidator,
    keys: await poolKeys(),
    phoenix,
    users,
    log: (event, data) => logs.push([event, data]),
  })
  return { sent, logs }
}

describe('liquidator tick', () => {
  it('sends a liquidation only for the position the program accepts, against that user and market', async () => {
    const alice = address('9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM')
    const bob = address('4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T')
    const aliceAccount = await userAccount(alice)
    const users = new Map([
      [aliceAccount, user(alice, [position(0, 10n)])],
      [await userAccount(bob), user(bob, [position(0, -3n)])],
    ])
    const { sent } = await run(users, (instruction) => {
      if (isReconcile(instruction)) return { err: null }
      return instruction.accounts?.[2]?.address === aliceAccount ? { err: null } : { err: notLiquidatable }
    })
    expect(sent).toHaveLength(1)
    const [liquidation] = sent[0] ?? []
    expect(liquidation?.accounts?.[2]?.address).toBe(aliceAccount)
    expect(liquidation?.accounts?.map((meta) => meta.address)).toContain(SOL_BOOK)
    expect(Buffer.from(liquidation?.data ?? []).toString('hex')).toBe(`${vectors.discriminators.liquidate}000101`)
  })

  it('never simulates users without positions, its own account, or positions in unknown markets', async () => {
    const alice = address('9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM')
    const users = new Map([
      [await userAccount(alice), user(alice, [position(5, 10n)])],
      [await userAccount(liquidator.address), user(liquidator.address, [position(0, 10n)])],
      [address('So11111111111111111111111111111111111111112'), user(alice, [])],
    ])
    const simulated: Instruction[] = []
    const { sent } = await run(users, (instruction) => {
      simulated.push(instruction)
      return { err: null }
    })
    expect(simulated.filter((instruction) => !isReconcile(instruction))).toEqual([])
    expect(sent).toEqual([])
  })

  it('logs refusals other than NotLiquidatable by name and sends nothing', async () => {
    const alice = address('9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM')
    const users = new Map([[await userAccount(alice), user(alice, [position(0, 10n)])]])
    const { sent, logs } = await run(users, (instruction) =>
      isReconcile(instruction) ? { err: null } : { err: { InstructionError: [0, { Custom: 6006n }] } },
    )
    expect(sent).toEqual([])
    expect(logs).toEqual([['liquidate-skipped', expect.objectContaining({ error: 'StaleMark' })]])
  })

  it('keeps liquidating other users when one send fails, and logs the failure', async () => {
    const alice = address('9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM')
    const bob = address('4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T')
    const aliceAccount = await userAccount(alice)
    const bobAccount = await userAccount(bob)
    const users = new Map([
      [aliceAccount, user(alice, [position(0, 10n)])],
      [bobAccount, user(bob, [position(0, -3n)])],
    ])
    const { sent, logs } = await run(
      users,
      () => ({ err: null }),
      (instruction) => instruction.accounts?.[2]?.address === aliceAccount,
    )
    expect(sent.map(([instruction]) => instruction?.accounts?.[2]?.address)).toEqual([bobAccount])
    expect(logs.map(([event]) => event)).toEqual(['liquidate-failed', 'liquidate'])
  })

  it('reports a failing reconcile simulation, which means every pool instruction is failing', async () => {
    const { sent, logs } = await run(new Map(), () => ({ err: { InstructionError: [0, { Custom: 6008n }] } }))
    expect(sent).toEqual([])
    expect(logs).toEqual([['reconcile-failed', { error: 'InvalidAccount' }]])
  })

  it('reconciles when Phoenix changes would pause the pool', async () => {
    const paused = poolWithSol()
    paused[9] = 1
    expect((await run(new Map(), () => ({ err: null, poolAfter: paused }))).sent).toHaveLength(1)
  })

  it('reconciles only when Phoenix changes moved value into insurance, not for bookkeeping', async () => {
    const unchanged = await run(new Map(), () => ({ err: null }))
    expect(unchanged.sent).toEqual([])

    const insuranceFundingSnapshot = 648 + 48
    const bookkeeping = poolWithSol()
    bookkeeping[insuranceFundingSnapshot] = 174
    expect((await run(new Map(), () => ({ err: null, poolAfter: bookkeeping }))).sent).toEqual([])

    const changed = poolWithSol()
    changed[80] = 1
    const absorbed = await run(new Map(), () => ({ err: null, poolAfter: changed }))
    expect(absorbed.sent).toHaveLength(1)
    expect(isReconcile(absorbed.sent[0]?.[0] as Instruction)).toBe(true)

  })
})
