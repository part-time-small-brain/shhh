import { ABANDONED_AFTER_SLOTS, ata, type PhoenixAccounts, poolKeys, USDC_MINT, type UserAccount, userAccount } from '@shhh/sdk'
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
  rentPaid: false,
  rentPaidWithUsdcAccount: false,
  createdSlot: 0n,
  owner,
  collateral: 0n,
  positions,
})
const notLiquidatable = { InstructionError: [0, { Custom: 6003n }] }

type Outcome = (instruction: Instruction) => { err: unknown; poolAfter?: Uint8Array }

function fakeChain(outcome: Outcome, failSend: (instruction: Instruction) => boolean, pool = poolWithSol(), slot = 0n) {
  const sent: Instruction[][] = []
  const dataOf = ({ accounts, data }: Instruction) => JSON.stringify([accounts, [...(data ?? [])]])
  const chain: Chain = {
    pool: async () => pool,
    slot: async () => slot,
    simulate: async ([instruction]) => {
      const closed = sent.some(([before]) => dataOf(before!) === dataOf(instruction!) && !isReconcile(instruction!) && !isClose(instruction!))
      if (closed) return { err: notLiquidatable, poolAfter: pool }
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
const isClose = (instruction: Instruction) =>
  Buffer.from(instruction.data ?? []).toString('hex') === vectors.discriminators.close_account

async function run(users: Map<Address, UserAccount>, outcome: Outcome, failSend = (_: Instruction) => false) {
  const { chain, sent } = fakeChain(outcome, failSend)
  const logs: [string, Record<string, unknown>][] = []
  const failed = await tick(chain, {
    signer: liquidator,
    keys: await poolKeys(),
    phoenix,
    users,
    log: (event, data) => logs.push([event, data]),
  }).then(
    () => undefined,
    (error: Error) => error.message,
  )
  return { sent, logs, failed }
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

  it('liquidates the largest position first, so dust accounts cannot hold it up', async () => {
    const alice = address('9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM')
    const bob = address('4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T')
    const bobAccount = await userAccount(bob)
    const users = new Map([
      [await userAccount(alice), user(alice, [{ ...position(0, 1n), virtualQuoteLots: -60n }])],
      [bobAccount, user(bob, [{ ...position(0, -900n), virtualQuoteLots: 54_000n }])],
    ])
    const { sent, failed } = await run(users, () => ({ err: null }))
    expect(sent.map(([instruction]) => instruction?.accounts?.[2]?.address)[0]).toBe(bobAccount)
    expect(sent).toHaveLength(2)
    expect(failed).toBeUndefined()
  })

  it('keeps closing a position one transaction cannot finish, and insurance positions too', async () => {
    const alice = address('9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM')
    const pool = poolWithSol()
    const insuranceBaseLots = 648 + 32
    pool[insuranceBaseLots] = 9
    const left = { [vectors.discriminators.liquidate]: 3, [vectors.discriminators.close_insurance_position]: 2 }
    const sent: string[] = []
    const kind = (instruction: Instruction | undefined) => Buffer.from(instruction?.data ?? []).toString('hex').slice(0, 16)
    const chain: Chain = {
      pool: async () => pool,
      slot: async () => 0n,
      simulate: async ([instruction]) => {
        if (isReconcile(instruction!)) return { err: null, poolAfter: pool }
        const done = kind(instruction) === vectors.discriminators.liquidate ? notLiquidatable : { InstructionError: [0, 'InvalidArgument'] }
        return { err: left[kind(instruction)] ? null : done, poolAfter: pool }
      },
      send: async ([instruction]) => {
        left[kind(instruction)]!--
        sent.push(kind(instruction))
        return 'sig'
      },
    }
    await tick(chain, { signer: liquidator, keys: await poolKeys(), phoenix, users: new Map([[await userAccount(alice), user(alice, [position(0, 10n)])]]), log: () => {} })
    expect(sent).toEqual([...Array(3).fill(vectors.discriminators.liquidate), ...Array(2).fill(vectors.discriminators.close_insurance_position)])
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

  it('logs refusals other than NotLiquidatable by name, sends nothing and fails the pass', async () => {
    const alice = address('9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM')
    const users = new Map([[await userAccount(alice), user(alice, [position(0, 10n)])]])
    const { sent, logs, failed } = await run(users, (instruction) =>
      isReconcile(instruction) ? { err: null } : { err: { InstructionError: [0, { Custom: 6006n }] } },
    )
    expect(sent).toEqual([])
    expect(logs).toEqual([['liquidate-skipped', expect.objectContaining({ error: 'StaleMark' })]])
    expect(failed).toContain('1 liquidations')
  })

  it('still checks every other user when the RPC fails on one, then reports the pass as failed', async () => {
    const alice = address('9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM')
    const bob = address('4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T')
    const aliceAccount = await userAccount(alice)
    const bobAccount = await userAccount(bob)
    const { chain, sent } = fakeChain(
      (instruction) => {
        if (instruction.accounts?.[2]?.address === aliceAccount) throw new Error('HTTP 429')
        return { err: null }
      },
      () => false,
    )
    const logs: string[] = []
    const users = new Map([
      [aliceAccount, user(alice, [position(0, 10n)])],
      [bobAccount, user(bob, [position(0, -3n)])],
    ])
    const pass = tick(chain, { signer: liquidator, keys: await poolKeys(), phoenix, users, log: (event) => logs.push(event) })
    await expect(pass).rejects.toThrow('1 positions could not be checked')
    expect(sent.map(([instruction]) => instruction?.accounts?.[2]?.address)).toEqual([bobAccount])
    expect(logs).toEqual(['liquidate-unchecked', 'liquidate'])
  })

  it('keeps liquidating other users when one send fails, logs the failure and fails the pass', async () => {
    const alice = address('9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM')
    const bob = address('4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T')
    const aliceAccount = await userAccount(alice)
    const bobAccount = await userAccount(bob)
    const users = new Map([
      [aliceAccount, user(alice, [position(0, 10n)])],
      [bobAccount, user(bob, [position(0, -3n)])],
    ])
    const { sent, logs, failed } = await run(
      users,
      () => ({ err: null }),
      (instruction) => instruction.accounts?.[2]?.address === aliceAccount,
    )
    expect(sent.map(([instruction]) => instruction?.accounts?.[2]?.address)).toEqual([bobAccount])
    expect(logs.map(([event]) => event)).toEqual(['liquidate-failed', 'liquidate'])
    expect(failed).toContain('1 liquidations')
  })

  it('reports a failing reconcile simulation, which means every pool instruction is failing', async () => {
    const { sent, logs, failed } = await run(new Map(), () => ({ err: { InstructionError: [0, { Custom: 6008n }] } }))
    expect(sent).toEqual([])
    expect(logs).toEqual([['reconcile-failed', { error: 'InvalidAccount' }]])
    expect(failed).toContain('1 liquidations or reconciles')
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

describe('abandoned accounts', () => {
  const receiver = address('4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T')
  const alice = address('9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM')
  const withReceiver = (key: Address) => {
    const pool = poolWithSol()
    pool.set(getAddressEncoder().encode(key), 1128)
    return pool
  }
  const alias = alice
  const neverDeposited = (createdSlot: bigint): UserAccount => ({ ...user(alice, []), setupPending: true, createdSlot })

  async function keep(users: Map<Address, UserAccount>, pool: Uint8Array, slot: bigint, outcome: Outcome) {
    const { chain, sent } = fakeChain(outcome, () => false, pool, slot)
    const logs: string[] = []
    await tick(chain, { signer: liquidator, keys: await poolKeys(), phoenix, users, log: (event) => logs.push(event) })
    return { sent: sent.flat().filter(isClose), logs }
  }

  it('closes an empty account that never deposited, seven days on, into the rent receiver, and forgets it', async () => {
    const account = await userAccount(alice)
    const users = new Map([[account, neverDeposited(10n)]])
    const young = await keep(users, withReceiver(receiver), 9n + ABANDONED_AFTER_SLOTS, () => ({ err: null }))
    expect(young.sent).toEqual([])
    const { sent, logs } = await keep(users, withReceiver(receiver), 10n + ABANDONED_AFTER_SLOTS, () => ({ err: null }))
    expect(sent.map((instruction) => instruction.accounts?.map((meta) => meta.address))).toEqual([
      [liquidator.address, account, (await poolKeys()).pool, receiver, expect.any(String), expect.any(String)],
    ])
    expect(logs).toContain('close-abandoned')
    expect(users.size).toBe(0)
  })

  it('does nothing without a rent receiver and forgets accounts the program says are gone', async () => {
    const account = await userAccount(alice)
    const users = new Map([[account, neverDeposited(10n)]])
    const late = 10n + ABANDONED_AFTER_SLOTS
    const unset = await keep(users, poolWithSol(), late, () => ({ err: null }))
    expect(unset.sent).toEqual([])
    const gone = await keep(users, withReceiver(receiver), late, (instruction) =>
      isClose(instruction) ? { err: { InstructionError: [0, { Custom: 6008n }] } } : { err: null },
    )
    expect(gone.sent).toEqual([])
    expect(users.size).toBe(0)
  })

  it("closes without the USDC account when that account no longer belongs to the alias, so the pool account's rent still comes back", async () => {
    const account = await userAccount(alice)
    const users = new Map([[account, neverDeposited(10n)]])
    const ownUsdc = await ata(alice, USDC_MINT)
    const { sent, logs } = await keep(users, withReceiver(receiver), 10n + ABANDONED_AFTER_SLOTS, (instruction) =>
      instruction.accounts?.[4]?.address === ownUsdc ? { err: { InstructionError: [0, { Custom: 6008n }] } } : { err: null },
    )
    expect(sent.map((instruction) => instruction.accounts?.[4]?.address)).toEqual([liquidator.address])
    expect(logs).toContain('close-abandoned')
    expect(users.size).toBe(0)
  })

  it('keeps an account it failed to close, and never closes its own', async () => {
    const account = await userAccount(alias)
    const own = await userAccount(liquidator.address)
    const users = new Map([
      [account, neverDeposited(10n)],
      [own, { ...neverDeposited(10n), owner: liquidator.address }],
    ])
    const { chain, sent } = fakeChain(() => ({ err: null }), isClose, withReceiver(receiver), 10n + ABANDONED_AFTER_SLOTS)
    const logs: string[] = []
    await tick(chain, { signer: liquidator, keys: await poolKeys(), phoenix, users, log: (event) => logs.push(event) })
    expect(sent.flat().filter(isClose)).toEqual([])
    expect(logs).toEqual(['close-abandoned-failed'])
    expect([...users.keys()]).toEqual([account, own])
  })

  it('never touches accounts that deposited or still hold collateral', async () => {
    const users = new Map([
      [await userAccount(alice), { ...neverDeposited(10n), setupPending: false }],
      [address('So11111111111111111111111111111111111111112'), { ...neverDeposited(10n), collateral: 5n }],
    ])
    const simulated: Instruction[] = []
    await keep(users, withReceiver(receiver), 10n ** 12n, (instruction) => {
      simulated.push(instruction)
      return { err: null }
    })
    expect(simulated.filter(isClose)).toEqual([])
  })
})
