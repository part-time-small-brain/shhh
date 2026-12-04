import { planFunding, walletLinks } from '@nameless/core'
import type { Address } from '@solana/kit'
import {
  AddressLookupTableAccount,
  type Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { privacyCash } from './privacy-cash.ts'
import { RailError, type RailOwner } from './rail.ts'

const RATE = 0.0035
const RENT = 0.4091491035163644
const sdk = vi.hoisted(() => ({
  rate: 0,
  notes: [] as bigint[],
  depositSPL: vi.fn(),
  withdrawSPL: vi.fn(),
}))

vi.mock('@lightprotocol/hasher.rs', () => ({ WasmFactory: { getInstance: async () => ({}) } }))
vi.mock('privacycash/utils', () => ({
  EncryptionService: class {
    deriveEncryptionKeyFromSignature() {}
  },
  getConfig: async (key: string) =>
    ({ withdraw_fee_rate: sdk.rate, rent_fees: { usdc: RENT }, minimum_withdrawal: { usdc: 2 } })[key],
  getUtxosSPL: async () => sdk.notes.map((n) => ({ amount: { toString: () => n.toString() } })),
  depositSPL: sdk.depositSPL,
  withdrawSPL: sdk.withdrawSPL,
}))

const sdkReceives = (gross: bigint) => gross - BigInt(Math.floor(Number(gross) * sdk.rate + 1e6 * RENT))
const key = () => Keypair.generate().publicKey
const USDC = 1_000_000n

describe('privacy cash adapter', () => {
  const main = key()
  const alias = key()
  const table = key()
  let signed: VersionedTransaction[]
  let tables: Record<string, PublicKey[]>
  const owner: RailOwner = {
    address: main.toBase58() as Address,
    signMessage: async () => new Uint8Array(64),
    signTransaction: async (tx) => {
      signed.push(tx)
      return tx
    },
  }
  const connection = {
    getAddressLookupTable: async (k: PublicKey) => ({
      value: tables[k.toBase58()] ? new AddressLookupTableAccount({ key: k, state: lookupState(tables[k.toBase58()]!) }) : null,
    }),
  } as unknown as Connection
  const recipientConnection = {} as Connection
  const open = () => privacyCash.open(owner, { connections: { owner: connection, recipient: recipientConnection }, keyBasePath: '/circuit2', keepOut: [alias.toBase58() as Address] })

  beforeEach(() => {
    signed = []
    tables = {}
    sdk.rate = RATE
    sdk.notes = [1_000n * USDC]
    sdk.depositSPL.mockReset()
    sdk.withdrawSPL.mockReset()
    sdk.withdrawSPL.mockImplementation(async ({ base_units }) => ({ isPartial: false, tx: 'sig', base_units: Number(sdkReceives(BigInt(base_units))) }))
  })

  it('terms make every planned chunk land exactly under the SDK fee math', async () => {
    const terms = await (await open()).terms()
    for (const level of ['fast', 'balanced', 'max'] as const) {
      for (const chunk of planFunding(10_000n * USDC, level, terms)) expect(sdkReceives(chunk.gross)).toBe(chunk.amount)
    }
  })

  it('withdraws the planned gross to the alias with no referral id', async () => {
    const session = await open()
    const [chunk] = planFunding(1_000n * USDC, 'fast', await session.terms())
    expect(await session.withdrawTo(alias.toBase58() as Address, chunk!)).toBe('sig')
    const call = sdk.withdrawSPL.mock.calls[0]![0]
    expect(call.base_units).toBe(Number(chunk!.gross))
    expect(call.recipient.toBase58()).toBe(alias.toBase58())
    expect(call).not.toHaveProperty('referralId')
  })

  it('keeps the owner RPC out of the withdrawal and the recipient RPC out of the deposit', async () => {
    const session = await open()
    sdk.depositSPL.mockResolvedValueOnce({ tx: 'deposit-sig' })
    await session.deposit(10n * USDC)
    await session.withdrawTo(alias.toBase58() as Address, planFunding(1_000n * USDC, 'fast', await session.terms())[0]!)
    expect(sdk.depositSPL.mock.calls[0]![0].connection).toBe(connection)
    expect(sdk.withdrawSPL.mock.calls[0]![0].connection).toBe(recipientConnection)
  })

  it('refuses a chunk planned under fees the rail no longer charges', async () => {
    const session = await open()
    const chunk = planFunding(1_000n * USDC, 'fast', await session.terms())[0]!
    sdk.rate = 0.004
    await expect(session.withdrawTo(alias.toBase58() as Address, chunk)).rejects.toMatchObject({ outcome: 'failed' })
    expect(sdk.withdrawSPL).not.toHaveBeenCalled()
  })

  it("refuses to withdraw to the depositing wallet or its USDC account", async () => {
    const session = await open()
    for (const to of await walletLinks(main.toBase58() as Address)) {
      await expect(session.withdrawTo(to, { amount: 2n * USDC, gross: 2_416_149n })).rejects.toMatchObject({ outcome: 'failed' })
    }
    expect(sdk.withdrawSPL).not.toHaveBeenCalled()
  })

  it('refuses when the two largest notes fall short even though the total covers it', async () => {
    sdk.notes = [40n * USDC, 40n * USDC, 40n * USDC]
    const session = await open()
    expect(await session.balance()).toBe(120n * USDC)
    await expect(session.withdrawTo(alias.toBase58() as Address, { amount: 99n * USDC, gross: 99_756_623n })).rejects.toMatchObject({ outcome: 'failed' })
    expect(sdk.withdrawSPL).not.toHaveBeenCalled()
  })

  it('flags a partial or off-amount withdrawal as unknown, with its tx', async () => {
    const session = await open()
    const chunk = planFunding(1_000n * USDC, 'fast', await session.terms())[0]!
    sdk.withdrawSPL.mockResolvedValueOnce({ isPartial: true, tx: 'partial-sig', base_units: Number(chunk.amount) })
    await expect(session.withdrawTo(alias.toBase58() as Address, chunk)).rejects.toMatchObject({ outcome: 'unknown', message: expect.stringContaining('partial-sig') })
    sdk.withdrawSPL.mockResolvedValueOnce({ isPartial: false, tx: 'off-sig', base_units: Number(chunk.amount + 1n) })
    await expect(session.withdrawTo(alias.toBase58() as Address, chunk)).rejects.toMatchObject({ outcome: 'unknown' })
  })

  it.each([
    [new Error('Service rejected'), 'refused'],
    [new Error('High risk address'), 'refused'],
    [Object.assign(new Error('failed on-chain'), { code: 'TRANSACTION_FAILED' }), 'failed'],
    [Object.assign(new Error('may have been submitted'), { code: 'TRANSACTION_STATUS_UNKNOWN' }), 'unknown'],
    [Object.assign(new Error('risk check timed out'), { code: 'TRANSACTION_STATUS_UNKNOWN' }), 'unknown'],
    [new Error('fetch failed before submitting'), 'failed'],
  ])('maps the SDK error %s to %s', async (error, outcome) => {
    sdk.withdrawSPL.mockRejectedValueOnce(error)
    const session = await open()
    const chunk = planFunding(1_000n * USDC, 'fast', await session.terms())[0]!
    const thrown = await session.withdrawTo(alias.toBase58() as Address, chunk).catch((e) => e)
    expect(thrown).toBeInstanceOf(RailError)
    expect(thrown.outcome).toBe(outcome)
  })

  describe('deposit', () => {
    const depositTx = (loaded: PublicKey) => {
      const instruction = new TransactionInstruction({
        programId: SystemProgram.programId,
        keys: [
          { pubkey: main, isSigner: true, isWritable: true },
          { pubkey: loaded, isSigner: false, isWritable: true },
        ],
      })
      const message = new TransactionMessage({ payerKey: main, recentBlockhash: PublicKey.default.toBase58(), instructions: [instruction] })
      return new VersionedTransaction(message.compileToV0Message([new AddressLookupTableAccount({ key: table, state: lookupState([key(), loaded]) })]))
    }
    const sdkSigns = (tx: VersionedTransaction) =>
      sdk.depositSPL.mockImplementationOnce(async ({ transactionSigner }) => ({ tx: (await transactionSigner(tx)) && 'deposit-sig' }))

    it('signs a deposit whose lookup table loads only rail accounts, with no referrer', async () => {
      const rail = key()
      const tx = depositTx(rail)
      tables[table.toBase58()] = [key(), rail]
      sdkSigns(tx)
      expect(await (await open()).deposit(10n * USDC)).toBe('deposit-sig')
      expect(signed).toHaveLength(1)
      expect(sdk.depositSPL.mock.calls[0]![0]).not.toHaveProperty('referrer')
    })

    it('never lets the main wallet sign a deposit that loads the alias through a lookup table', async () => {
      tables[table.toBase58()] = [key(), alias]
      sdkSigns(depositTx(alias))
      await expect((await open()).deposit(10n * USDC)).rejects.toMatchObject({ outcome: 'failed', message: expect.stringContaining(alias.toBase58()) })
      expect(signed).toHaveLength(0)
    })

    it('refuses an amount the SDK would round as a float', async () => {
      await expect((await open()).deposit(2n ** 53n + 1n)).rejects.toMatchObject({ outcome: 'failed', message: expect.stringContaining('out of range') })
      expect(sdk.depositSPL).not.toHaveBeenCalled()
    })
  })
})

function lookupState(addresses: PublicKey[]) {
  return { deactivationSlot: BigInt('18446744073709551615'), lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, addresses }
}
