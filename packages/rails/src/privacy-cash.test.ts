import { grossFor, planFunding, walletLinks } from '@nameless/core'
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

const sdk = vi.hoisted(() => ({
  rate: 0,
  rent: 0,
  notes: [] as bigint[],
  configDown: false,
  notesDown: false,
  keys: [] as Uint8Array[],
  loggers: [] as ((level: string, message: string) => void)[],
  depositSPL: vi.fn(),
  withdrawSPL: vi.fn(),
}))

vi.mock('@lightprotocol/hasher.rs', () => ({ WasmFactory: { getInstance: async () => ({}) } }))
vi.mock('privacycash/utils', () => ({
  EncryptionService: class {
    deriveEncryptionKeyFromSignature(signature: Uint8Array) {
      sdk.keys.push(signature)
    }
  },
  getConfig: async (key: string) => {
    if (sdk.configDown) throw new Error('fetch failed')
    return { withdraw_fee_rate: sdk.rate, rent_fees: { usdc: sdk.rent }, minimum_withdrawal: { usdc: 2 } }[key]
  },
  getUtxosSPL: async () => {
    if (sdk.notesDown) throw new Error('HTTP error! status: 502')
    return sdk.notes.map((n) => ({ amount: { toString: () => n.toString() } }))
  },
  setLogger: (logger: (level: string, message: string) => void) => sdk.loggers.push(logger),
  depositSPL: sdk.depositSPL,
  withdrawSPL: sdk.withdrawSPL,
}))

const sdkFee = (gross: bigint) => BigInt(Math.floor(Number(gross) * sdk.rate + 1e6 * sdk.rent))
const key = () => Keypair.generate().publicKey
const USDC = 1_000_000n
const ORIGIN = 'https://nameless.trade'

describe('privacy cash adapter', () => {
  const main = key()
  const alias = key()
  const aliasAddress = alias.toBase58() as Address
  const table = key()
  let signed: VersionedTransaction[]
  let messages: Uint8Array[]
  let tables: Record<string, { addresses: PublicKey[]; authority?: PublicKey }>
  const owner: RailOwner = {
    address: main.toBase58() as Address,
    signMessage: async (message) => {
      messages.push(message)
      return new Uint8Array(64).fill(messages.length)
    },
    signTransaction: async (tx) => {
      signed.push(tx)
      return tx
    },
  }
  const ownerRpc = {
    name: 'owner',
    getMultipleAccountsInfo: vi.fn(),
    getAddressLookupTable: async (k: PublicKey) => {
      const found = tables[k.toBase58()]
      return { value: found ? new AddressLookupTableAccount({ key: k, state: lookupState(found.addresses, found.authority) }) : null }
    },
  }
  const recipientRpc = { name: 'recipient' } as unknown as Connection
  const open = (plan = 'p1') =>
    privacyCash.open(owner, {
      connections: { owner: ownerRpc as unknown as Connection, recipient: recipientRpc },
      keyBasePath: '/circuit2',
      keepOut: [aliasAddress],
      origin: ORIGIN,
      plan,
    })

  beforeEach(() => {
    signed = []
    messages = []
    tables = {}
    sdk.rate = 0.0035
    sdk.rent = 0.4091491035163644
    sdk.notes = [1_000_000n * USDC]
    sdk.configDown = false
    sdk.notesDown = false
    sdk.keys = []
    ownerRpc.getMultipleAccountsInfo.mockReset()
    sdk.depositSPL.mockReset()
    sdk.withdrawSPL.mockReset()
    sdk.withdrawSPL.mockImplementation(async ({ base_units }) => ({ isPartial: false, tx: 'sig', base_units: Number(BigInt(base_units) - sdkFee(BigInt(base_units))) }))
  })

  it('silences the SDK logger before any call so W and amounts never reach the console', () => {
    expect(sdk.loggers).toHaveLength(1)
    const log = vi.spyOn(console, 'log')
    sdk.loggers[0]!('debug', `User wallet: ${main.toBase58()}`)
    expect(log).not.toHaveBeenCalled()
  })

  it('derives the note key from a message bound to our origin, the owner and the plan', async () => {
    await open('plan-a')
    await open('plan-b')
    const [a, b] = messages.map((m) => new TextDecoder().decode(m))
    expect(a).toContain('nameless.trade wants you to sign in')
    expect(a).toContain(main.toBase58())
    expect(a).toContain('plan plan-a')
    expect(b).toBe(a!.replace('plan plan-a', 'plan plan-b'))
    expect(sdk.keys).toEqual([new Uint8Array(64).fill(1), new Uint8Array(64).fill(2)])
  })

  it.each([
    ['an origin with a path', { origin: `${ORIGIN}/`, plan: 'p1' }],
    ['a plan id that injects a line', { origin: ORIGIN, plan: 'p1\nURI: https://evil.example' }],
  ])('refuses %s before asking the owner to sign', async (_, options) => {
    const connections = { owner: ownerRpc as unknown as Connection, recipient: recipientRpc }
    await expect(privacyCash.open(owner, { connections, keyBasePath: '/circuit2', keepOut: [aliasAddress], ...options })).rejects.toThrow()
    expect(messages).toHaveLength(0)
  })

  it('lands every planned chunk exactly under the SDK fee math', async () => {
    const session = await open()
    for (const level of ['fast', 'balanced', 'max'] as const) {
      for (const { amount } of planFunding(10_000n * USDC, level, await session.terms())) {
        await expect(session.withdrawTo(aliasAddress, amount)).resolves.toBe('sig')
      }
    }
  })

  it('withdraws the gross for the current fee to the alias over the recipient RPC, with no referral id', async () => {
    const session = await open()
    const [chunk] = planFunding(1_000n * USDC, 'fast', await session.terms())
    expect(await session.withdrawTo(aliasAddress, chunk!.amount)).toBe('sig')
    const call = sdk.withdrawSPL.mock.calls[0]![0]
    expect(call.base_units).toBe(Number(grossFor(chunk!.amount, sdkFee)))
    expect(call.recipient.toBase58()).toBe(alias.toBase58())
    expect(call.connection).toBe(recipientRpc)
    expect(call).not.toHaveProperty('referralId')
  })

  it('still lands the exact amount when the fixed fee rises between planning and sending', async () => {
    sdk.rent = 0.397
    const session = await open()
    const chunks = planFunding(1_000n * USDC, 'balanced', await session.terms())
    sdk.rent = 0.409
    for (const { amount } of chunks) await expect(session.withdrawTo(aliasAddress, amount)).resolves.toBe('sig')
    const sent = sdk.withdrawSPL.mock.calls.map(([call]) => BigInt(call.base_units))
    expect(sent.map((gross) => gross - sdkFee(gross))).toEqual(chunks.map((c) => c.amount))
  })

  it('refuses to withdraw to the depositing wallet or its USDC account', async () => {
    const session = await open()
    for (const to of await walletLinks(main.toBase58() as Address)) {
      await expect(session.withdrawTo(to, 2n * USDC)).rejects.toMatchObject({ outcome: 'failed' })
    }
    expect(sdk.withdrawSPL).not.toHaveBeenCalled()
  })

  it('refuses when the two largest notes fall short even though the total covers it', async () => {
    sdk.notes = [40n * USDC, 40n * USDC, 40n * USDC]
    const session = await open()
    expect(await session.balance()).toBe(120n * USDC)
    await expect(session.withdrawTo(aliasAddress, 99n * USDC)).rejects.toMatchObject({ outcome: 'failed' })
    expect(sdk.withdrawSPL).not.toHaveBeenCalled()
  })

  it.each([
    ['the note lookup', () => (sdk.notesDown = true)],
    ['the rail config', () => (sdk.configDown = true)],
  ])('maps a failure in %s before sending to failed', async (_, breakIt) => {
    const session = await open()
    breakIt()
    await expect(session.withdrawTo(aliasAddress, 100n * USDC)).rejects.toMatchObject({ outcome: 'failed' })
    await expect(session.balance().then(() => session.terms())).rejects.toMatchObject({ outcome: 'failed' })
    expect(sdk.withdrawSPL).not.toHaveBeenCalled()
  })

  it('flags a partial or off-amount withdrawal as unknown, with its tx', async () => {
    const session = await open()
    const amount = 100n * USDC
    sdk.withdrawSPL.mockResolvedValueOnce({ isPartial: true, tx: 'partial-sig', base_units: Number(amount) })
    await expect(session.withdrawTo(aliasAddress, amount)).rejects.toMatchObject({ outcome: 'unknown', message: expect.stringContaining('partial-sig') })
    sdk.withdrawSPL.mockResolvedValueOnce({ isPartial: false, tx: 'off-sig', base_units: Number(amount + 1n) })
    await expect(session.withdrawTo(aliasAddress, amount)).rejects.toMatchObject({ outcome: 'unknown' })
  })

  it.each([
    [new Error('Service rejected'), 'refused'],
    [new Error('High risk address'), 'refused'],
    [Object.assign(new Error('failed on-chain'), { code: 'TRANSACTION_FAILED' }), 'failed'],
    [Object.assign(new Error('may have been submitted'), { code: 'TRANSACTION_STATUS_UNKNOWN' }), 'unknown'],
    [Object.assign(new Error('risk check timed out'), { code: 'TRANSACTION_STATUS_UNKNOWN' }), 'unknown'],
    [new Error('fetch failed before submitting'), 'failed'],
  ])('maps the SDK withdrawal error %s to %s', async (error, outcome) => {
    sdk.withdrawSPL.mockRejectedValueOnce(error)
    const thrown = await (await open()).withdrawTo(aliasAddress, 100n * USDC).catch((e) => e)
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
    const sdkDeposits = (tx: VersionedTransaction) =>
      sdk.depositSPL.mockImplementationOnce(async ({ connection, transactionSigner }) => {
        if (sdk.notes.length) await connection.getMultipleAccountsInfo(sdk.notes.map(() => key()))
        await transactionSigner(tx)
        return { tx: 'deposit-sig' }
      })
    const railAccount = () => {
      const account = key()
      tables[table.toBase58()] = { addresses: [key(), account] }
      return account
    }

    beforeEach(() => {
      sdk.notes = []
    })

    it('signs a fresh-plan deposit over the owner RPC whose lookup table loads only rail accounts, with no referrer', async () => {
      sdkDeposits(depositTx(railAccount()))
      expect(await (await open()).deposit(10n * USDC)).toBe('deposit-sig')
      expect(signed).toHaveLength(1)
      const call = sdk.depositSPL.mock.calls[0]![0]
      expect(call.connection.name).toBe('owner')
      expect(call).not.toHaveProperty('referrer')
    })

    it('refuses before the owner signs when the plan key already has notes, without asking the owner RPC for nullifiers', async () => {
      sdk.notes = [5n * USDC]
      sdkDeposits(depositTx(railAccount()))
      await expect((await open()).deposit(10n * USDC)).rejects.toMatchObject({ outcome: 'failed' })
      expect(signed).toHaveLength(0)
      expect(ownerRpc.getMultipleAccountsInfo).not.toHaveBeenCalled()
    })

    it('never lets the main wallet sign a deposit that loads the alias through a lookup table', async () => {
      tables[table.toBase58()] = { addresses: [key(), alias] }
      sdkDeposits(depositTx(alias))
      await expect((await open()).deposit(10n * USDC)).rejects.toMatchObject({ outcome: 'failed', message: expect.stringContaining(alias.toBase58()) })
      expect(signed).toHaveLength(0)
    })

    it("refuses a deposit that loads the alias's USDC account when only the alias address was kept out", async () => {
      const [, aliasUsdc] = await walletLinks(aliasAddress)
      const loaded = new PublicKey(aliasUsdc!)
      tables[table.toBase58()] = { addresses: [key(), loaded] }
      sdkDeposits(depositTx(loaded))
      await expect((await open()).deposit(10n * USDC)).rejects.toMatchObject({ outcome: 'failed', message: expect.stringContaining(aliasUsdc!) })
      expect(signed).toHaveLength(0)
    })

    it("refuses a lookup table owned by the alias's USDC account", async () => {
      const tx = depositTx(railAccount())
      const [, aliasUsdc] = await walletLinks(aliasAddress)
      tables[table.toBase58()]!.authority = new PublicKey(aliasUsdc!)
      sdkDeposits(tx)
      await expect((await open()).deposit(10n * USDC)).rejects.toMatchObject({ outcome: 'failed', message: expect.stringContaining(aliasUsdc!) })
      expect(signed).toHaveLength(0)
    })

    it('refuses when a lookup table cannot be fetched', async () => {
      sdkDeposits(depositTx(key()))
      await expect((await open()).deposit(10n * USDC)).rejects.toMatchObject({ outcome: 'failed', message: expect.stringContaining('not found') })
      expect(signed).toHaveLength(0)
    })

    it('refuses to relay a deposit the wallet changed while signing', async () => {
      sdkDeposits(depositTx(railAccount()))
      vi.spyOn(owner, 'signTransaction').mockImplementationOnce(async (tx) => {
        tx.message.compiledInstructions.push({ programIdIndex: 0, accountKeyIndexes: [], data: new Uint8Array([1]) })
        return tx
      })
      await expect((await open()).deposit(10n * USDC)).rejects.toMatchObject({ outcome: 'failed', message: expect.stringContaining('changed') })
    })

    it('treats a refused deposit as unknown since the signed tx may still land', async () => {
      sdk.depositSPL.mockRejectedValueOnce(new Error('Service rejected'))
      await expect((await open()).deposit(10n * USDC)).rejects.toMatchObject({ outcome: 'unknown' })
    })

    it('refuses an amount the SDK would round as a float', async () => {
      await expect((await open()).deposit(2n ** 53n + 1n)).rejects.toMatchObject({ outcome: 'failed', message: expect.stringContaining('out of range') })
      expect(sdk.depositSPL).not.toHaveBeenCalled()
    })
  })
})

function lookupState(addresses: PublicKey[], authority?: PublicKey) {
  return { deactivationSlot: BigInt('18446744073709551615'), lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, addresses, ...(authority && { authority }) }
}
