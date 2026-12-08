import { grossFor, planFunding, walletLinks } from '@shhh/core'
import { type Address, createKeyPairSignerFromPrivateKeyBytes, getBase58Decoder, type KeyPairSigner, signBytes } from '@solana/kit'
import {
  AddressLookupTableAccount,
  ComputeBudgetProgram,
  type Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { privacyCash } from './privacy-cash.ts'
import { RailError, type RailOwner, type Signed } from './rail.ts'

type NoteQuery = { connection: Connection; storage: Storage }

const sdk = vi.hoisted(() => ({
  rate: 0,
  rent: 0,
  notes: [] as bigint[],
  configDown: false,
  config: { withdraw_fee_rate: 0, rent_fees: { usdc: 0 }, withdraw_rent_fee: 0.006 } as Record<string, unknown> & { rent_fees: { usdc: number } },
  pending: false,
  keys: [] as Uint8Array[],
  relayed: [] as number[],
  loggers: [] as ((level: string, message: string) => void)[],
  depositSPL: vi.fn(),
  withdrawSPL: vi.fn(),
  deposit: vi.fn(),
  withdraw: vi.fn(),
  spent: new Set<string>(),
  async unspentNotes({ connection, storage }: NoteQuery) {
    const offset = Number(storage.getItem('offset') ?? 0)
    const cached: string[] = JSON.parse(storage.getItem('valid') ?? '[]')
    const fresh = sdk.notes.slice(offset).map(String)
    const pages = fresh.length ? fresh.map((note, i) => (i === fresh.length - 1 ? [note, ...cached] : [note])) : [cached]
    const valid: string[] = []
    for (const [i, page] of pages.entries()) {
      if (page.length) {
        const spent: unknown[] = await connection.getMultipleAccountsInfo(page as never)
        valid.push(...page.filter((_, j) => spent[j] === null))
      }
      storage.setItem('offset', String(offset + Math.min(i + 1, fresh.length)))
    }
    storage.setItem('valid', JSON.stringify(valid))
    return valid.map((note) => ({ amount: { toString: () => note } }))
  },
}))

vi.mock('@lightprotocol/hasher.rs', () => ({ WasmFactory: { getInstance: async () => ({}) } }))
vi.mock('privacycash/utils', async (importOriginal) => ({
  localstorageKey: (await importOriginal<typeof import('privacycash/utils')>()).localstorageKey,
  EncryptionService: class {
    deriveEncryptionKeyFromSignature(signature: Uint8Array) {
      sdk.keys.push(signature)
    }
  },
  getConfig: async (key: string) => {
    return sdk.config[key]
  },
  getUtxosSPL: (query: NoteQuery) => sdk.unspentNotes(query),
  getUtxos: (query: NoteQuery) => sdk.unspentNotes(query),
  setLogger: (logger: (level: string, message: string) => void) => sdk.loggers.push(logger),
  depositSPL: sdk.depositSPL,
  withdrawSPL: sdk.withdrawSPL,
  deposit: sdk.deposit,
  withdraw: sdk.withdraw,
}))

const sdkFee = (gross: bigint) => BigInt(Math.floor(Number(gross) * sdk.rate + 1e6 * sdk.config.rent_fees.usdc))
const sdkSolFee = (gross: bigint) => BigInt(Math.floor(Number(gross) * sdk.rate + 1e9 * 0.006))
const key = () => Keypair.generate().publicKey
const USDC = 1_000_000n
const ORIGIN = 'https://app.shhh.markets'
const RAIL_TABLE = new PublicKey('HEN49U2ySJ85Vc78qprSW9y6mFDhs1NczRxyppNHjofe')
const BLOCKHASH = { blockhash: key().toBase58(), lastValidBlockHeight: 1_234 }
const SIGNATURE = new Uint8Array(64).fill(9)
const unspentUnlessSpent = async (notes: string[]) => notes.map((note) => (sdk.spent.has(note) ? {} : null))

describe('privacy cash adapter', () => {
  let mainKey: KeyPairSigner
  let main: PublicKey
  const alias = key()
  const aliasAddress = alias.toBase58() as Address
  let signed: VersionedTransaction[]
  let messages: Uint8Array[]
  let tables: Record<string, PublicKey[]>
  let noted: Signed[]
  const onSigned = async (s: Signed) => void noted.push(s)
  const owner: RailOwner = {
    get address() {
      return mainKey.address
    },
    signMessage: async (message) => {
      messages.push(message)
      return signBytes(mainKey.keyPair.privateKey, message)
    },
    signTransaction: async (tx) => {
      signed.push(tx)
      tx.signatures[0] = SIGNATURE
      return tx
    },
  }
  const ownerRpc = {
    rpcEndpoint: 'https://owner.example',
    getMultipleAccountsInfo: vi.fn(),
    getAccountInfo: vi.fn(),
    getLatestBlockhash: vi.fn(async () => BLOCKHASH),
    getAddressLookupTable: vi.fn(async (k: PublicKey) => {
      const addresses = tables[k.toBase58()]
      return { value: addresses ? new AddressLookupTableAccount({ key: k, state: lookupState(addresses) }) : null }
    }),
  }
  const recipientRpc = {
    rpcEndpoint: 'https://recipient.example',
    getMultipleAccountsInfo: vi.fn(),
  }
  const options = (overrides = {}) => ({
    connections: { owner: ownerRpc as unknown as Connection, recipient: recipientRpc as unknown as Connection },
    keyBasePath: '/circuit2',
    keepOut: [aliasAddress],
    origin: ORIGIN,
    plan: 'p1',
    token: 'USDC' as const,
    ...overrides,
  })
  const open = (plan = 'p1') => privacyCash.open(owner, options({ plan }))

  beforeAll(async () => {
    mainKey = await createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(32).fill(3))
    main = new PublicKey(mainKey.address)
  })

  beforeEach(() => {
    signed = []
    messages = []
    tables = { [RAIL_TABLE.toBase58()]: [key(), key()] }
    noted = []
    sdk.rate = 0.0035
    sdk.rent = 0.4091491035163644
    sdk.notes = [1_000_000n * USDC]
    sdk.spent = new Set()
    sdk.configDown = false
    sdk.config = { withdraw_fee_rate: sdk.rate, rent_fees: { usdc: sdk.rent }, withdraw_rent_fee: 0.006 }
    vi.stubGlobal('fetch', async (url: string) => {
      if (sdk.configDown || url !== 'https://api3.privacycash.org/config') throw new Error('fetch failed')
      return Response.json({ withdraw_fee_rate: sdk.rate, rent_fees: { usdc: sdk.rent }, withdraw_rent_fee: 0.006, minimum_withdrawal: { usdc: 2, sol: 0.01 } })
    })
    sdk.pending = false
    sdk.keys = []
    sdk.relayed = []
    ownerRpc.getMultipleAccountsInfo.mockReset()
    ownerRpc.getAccountInfo.mockReset()
    recipientRpc.getMultipleAccountsInfo.mockReset()
    recipientRpc.getMultipleAccountsInfo.mockImplementation(unspentUnlessSpent)
    sdk.depositSPL.mockReset()
    sdk.withdrawSPL.mockReset()
    sdk.deposit.mockReset()
    sdk.withdraw.mockReset()
    sdk.withdrawSPL.mockImplementation(async (params) => {
      await sdk.unspentNotes(params)
      const gross = BigInt(params.base_units)
      sdk.relayed.push(params.base_units)
      return { isPartial: false, tx: 'sig', base_units: Number(gross - sdkFee(gross)), indexingPending: sdk.pending }
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('silences the SDK logger before any call so W and amounts never reach the console', () => {
    expect(sdk.loggers).toHaveLength(1)
    const log = vi.spyOn(console, 'log')
    sdk.loggers[0]!('debug', `User wallet: ${main.toBase58()}`)
    expect(log).not.toHaveBeenCalled()
  })

  it('derives the note key from a verified signature over a message bound to our origin, the owner and the plan', async () => {
    await open('plan-a')
    await open('plan-b')
    const [a, , b] = messages.map((m) => new TextDecoder().decode(m))
    expect(a).toContain('app.shhh.markets wants you to sign in')
    expect(a).toContain(main.toBase58())
    expect(a).toContain('plan plan-a')
    expect(b).toBe(a!.replace('plan plan-a', 'plan plan-b'))
    expect(sdk.keys).toEqual([await signBytes(mainKey.keyPair.privateKey, messages[0]!), await signBytes(mainKey.keyPair.privateKey, messages[2]!)])
  })

  it.each([
    ['a constant signature', async () => new Uint8Array(64), 'invalid signature'],
    ['a signature from another key', async (m: Uint8Array) => signBytes((await createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(32).fill(4))).keyPair.privateKey, m), 'invalid signature'],
    ['a different signature each time', async (m: Uint8Array) => (messages.push(m) > 1 ? new Uint8Array(64).fill(1) : signBytes(mainKey.keyPair.privateKey, m)), 'non-deterministically'],
  ])('refuses a wallet that returns %s before deriving a note key', async (_, signMessage, error) => {
    await expect(privacyCash.open({ ...owner, address: mainKey.address, signMessage }, options())).rejects.toThrow(error)
    expect(sdk.keys).toHaveLength(0)
  })

  it.each([
    ['an origin with a path', { origin: `${ORIGIN}/` }, 'not an origin'],
    ['a plan id that injects a line', { plan: 'p1\nURI: https://evil.example' }, 'bad plan id'],
    ['nothing to keep out', { keepOut: [] }, 'keepOut is empty'],
  ])('refuses %s before asking the owner to sign', async (_, overrides, error) => {
    await expect(privacyCash.open(owner, options(overrides) as Parameters<typeof privacyCash.open>[1])).rejects.toThrow(error)
    expect(messages).toHaveLength(0)
  })

  it("opens with one RPC provider for both sides and still withdraws over the recipient's connection, never the owner's", async () => {
    const sharedRecipient = { ...recipientRpc, rpcEndpoint: 'https://staked.owner.example/?api-key=other' }
    const session = await privacyCash.open(owner, options({ connections: { owner: ownerRpc as unknown as Connection, recipient: sharedRecipient as unknown as Connection } }))
    const [chunk] = planFunding(1_000n * USDC, 'fast', await session.terms())
    expect(await session.withdrawTo(aliasAddress, chunk!.amount)).toBe('sig')
    expect(sdk.withdrawSPL.mock.calls[0]![0].connection.rpcEndpoint).toBe(sharedRecipient.rpcEndpoint)
    expect(ownerRpc.getMultipleAccountsInfo).not.toHaveBeenCalled()
  })

  it('lands every planned chunk exactly under the SDK fee math', async () => {
    const session = await open()
    for (const level of ['fast', 'max'] as const) {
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
    expect(call.connection.rpcEndpoint).toBe(recipientRpc.rpcEndpoint)
    expect(call).not.toHaveProperty('referralId')
    expect(recipientRpc.getMultipleAccountsInfo).toHaveBeenCalled()
    expect(ownerRpc.getMultipleAccountsInfo).not.toHaveBeenCalled()
  })

  it('still lands the exact amount when the fixed fee moves mid-plan, though the SDK read it once at page load', async () => {
    sdk.rent = 0.397
    const session = await open()
    const chunks = planFunding(1_000n * USDC, 'max', await session.terms())
    for (const { amount } of chunks) {
      sdk.rent += 0.004
      await expect(session.withdrawTo(aliasAddress, amount)).resolves.toBe('sig')
      expect(sdk.config.rent_fees.usdc).toBe(sdk.rent)
    }
    const sent = sdk.withdrawSPL.mock.calls.map(([call]) => BigInt(call.base_units))
    const fees = chunks.map((_, i) => 0.397 + 0.004 * (i + 1))
    expect(sent.map((gross, i) => gross - BigInt(Math.floor(Number(gross) * 0.0035 + 1e6 * fees[i]!)))).toEqual(chunks.map((c) => c.amount))
  })

  it('lands exact amounts from two plans at once while the fee moves between their withdrawals', async () => {
    const [first, second] = [await open(), await open()]
    const started = first.withdrawTo(aliasAddress, 20n * USDC)
    sdk.rent += 0.05
    expect(await Promise.all([started, second.withdrawTo(aliasAddress, 30n * USDC)])).toEqual(['sig', 'sig'])
  })

  it('refuses a deposit whose payouts the SDK would then get wrong', async () => {
    const session = await open()
    sdk.rate = 0.004
    await expect(session.deposit(100n * USDC, async () => {})).rejects.toThrow('reload')
    expect(sdk.depositSPL).not.toHaveBeenCalled()
  })

  it('lands an exact SOL gas withdrawal under the SOL fee schedule, never through the USDC call', async () => {
    sdk.notes = [30_000_000n]
    sdk.withdraw.mockImplementation(async (params) => {
      await sdk.unspentNotes(params)
      const gross = BigInt(params.amount_in_lamports)
      return { isPartial: false, tx: 'gas-sig', amount_in_lamports: Number(gross - sdkSolFee(gross)), indexingPending: false }
    })
    const session = await privacyCash.open(owner, options({ token: 'SOL' }))
    const terms = await session.terms()
    expect(terms.minWithdrawal).toBe(10_000_000n)
    expect(await session.withdrawTo(aliasAddress, 10_000_000n)).toBe('gas-sig')
    const call = sdk.withdraw.mock.calls[0]![0]
    expect(BigInt(call.amount_in_lamports) - sdkSolFee(BigInt(call.amount_in_lamports))).toBe(10_000_000n)
    expect(call.recipient.toBase58()).toBe(aliasAddress)
    expect(sdk.withdrawSPL).not.toHaveBeenCalled()
  })

  it('refuses to withdraw to the depositing wallet or its USDC account', async () => {
    const session = await open()
    for (const to of await walletLinks(mainKey.address)) {
      await expect(session.withdrawTo(to, 2n * USDC)).rejects.toMatchObject({ outcome: 'failed' })
    }
    expect(sdk.withdrawSPL).not.toHaveBeenCalled()
  })

  it('refuses when the two largest notes fall short even though the total covers it', async () => {
    sdk.notes = [40n * USDC, 41n * USDC, 42n * USDC]
    const session = await open()
    expect(await session.balance()).toBe(123n * USDC)
    await expect(session.withdrawTo(aliasAddress, 99n * USDC)).rejects.toMatchObject({ outcome: 'failed' })
    expect(sdk.withdrawSPL).not.toHaveBeenCalled()
  })

  it('stops before sending when a fee it cannot update in the SDK changed', async () => {
    const session = await open()
    sdk.rate = 0.004
    await expect(session.withdrawTo(aliasAddress, 20n * USDC)).rejects.toMatchObject({ outcome: 'failed', message: expect.stringContaining('reload') })
    expect(sdk.withdrawSPL).not.toHaveBeenCalled()
  })

  it('quotes without asking the owner to sign or moving the fee a withdrawal in flight uses', async () => {
    sdk.config.rent_fees.usdc = 0.4
    sdk.rent = 0.5
    const quoted = await privacyCash.terms(recipientRpc as unknown as Connection, 'USDC')
    expect(messages).toHaveLength(0)
    expect(sdk.config.rent_fees.usdc).toBe(0.4)
    expect(quoted.fee(0n)).toBe(500_000n)
  })

  it('maps a rail config outage before sending to failed', async () => {
    const session = await open()
    sdk.configDown = true
    await expect(session.withdrawTo(aliasAddress, 100n * USDC)).rejects.toMatchObject({ outcome: 'failed' })
    await expect(session.terms()).rejects.toMatchObject({ outcome: 'failed' })
    expect(sdk.withdrawSPL).not.toHaveBeenCalled()
  })

  describe('recipient RPC outage', () => {
    it('gives up after a few attempts with failed instead of retrying forever, then recovers', async () => {
      const session = await open()
      recipientRpc.getMultipleAccountsInfo.mockRejectedValue(new Error('503'))
      await expect(session.balance()).rejects.toMatchObject({ outcome: 'failed', message: expect.stringContaining('503') })
      expect(recipientRpc.getMultipleAccountsInfo).toHaveBeenCalledTimes(3)
      recipientRpc.getMultipleAccountsInfo.mockImplementation(unspentUnlessSpent)
      expect(await session.balance()).toBe(1_000_000n * USDC)
    })

    it('rescans from the start after a failed page so notes on earlier pages are not lost', async () => {
      sdk.notes = [10n * USDC, 20n * USDC]
      const session = await open()
      recipientRpc.getMultipleAccountsInfo.mockImplementationOnce(unspentUnlessSpent).mockRejectedValue(new Error('503'))
      await expect(session.balance()).rejects.toMatchObject({ outcome: 'failed' })
      recipientRpc.getMultipleAccountsInfo.mockImplementation(unspentUnlessSpent)
      expect(await session.balance()).toBe(30n * USDC)
    })

    it('times out a lookup that never answers', async () => {
      const session = await open()
      vi.useFakeTimers()
      recipientRpc.getMultipleAccountsInfo.mockReturnValue(new Promise(() => {}))
      const result = session.balance().catch((e) => e)
      await vi.advanceTimersByTimeAsync(30_000)
      expect(await result).toMatchObject({ outcome: 'failed', message: expect.stringContaining('timed out') })
    })

    it("aborts the SDK's own note lookup inside a withdrawal before anything is relayed", async () => {
      const session = await open()
      sdk.withdrawSPL.mockImplementationOnce(async (params) => {
        recipientRpc.getMultipleAccountsInfo.mockRejectedValue(new Error('503'))
        await sdk.unspentNotes(params)
        sdk.relayed.push(params.base_units)
        return { isPartial: false, tx: 'sig', base_units: 0 }
      })
      await expect(session.withdrawTo(aliasAddress, 100n * USDC)).rejects.toMatchObject({ outcome: 'failed' })
      expect(sdk.relayed).toEqual([])
    })
  })

  it('flags a partial or off-amount withdrawal as unknown, with its tx', async () => {
    const session = await open()
    const amount = 100n * USDC
    sdk.withdrawSPL.mockResolvedValueOnce({ isPartial: true, tx: 'partial-sig', base_units: Number(amount) })
    await expect(session.withdrawTo(aliasAddress, amount)).rejects.toMatchObject({ outcome: 'unknown', tx: 'partial-sig' })
    sdk.withdrawSPL.mockResolvedValueOnce({ isPartial: false, tx: 'off-sig', base_units: Number(amount + 1n) })
    await expect(session.withdrawTo(aliasAddress, amount)).rejects.toMatchObject({ outcome: 'unknown', tx: 'off-sig' })
    sdk.withdrawSPL.mockRejectedValueOnce(Object.assign(new Error('may have been submitted'), { code: 'TRANSACTION_STATUS_UNKNOWN', signature: 'relayed-sig' }))
    await expect(session.withdrawTo(aliasAddress, amount)).rejects.toMatchObject({ outcome: 'unknown', tx: 'relayed-sig' })
  })

  it('runs one note scan or withdrawal at a time per session', async () => {
    let inFlight = 0
    let most = 0
    recipientRpc.getMultipleAccountsInfo.mockImplementation(async (notes: string[]) => {
      most = Math.max(most, ++inFlight)
      await new Promise((resolve) => setTimeout(resolve, 5))
      inFlight--
      return unspentUnlessSpent(notes)
    })
    const session = await open()
    const [a, b, sent] = await Promise.all([session.balance(), session.balance(), session.withdrawTo(aliasAddress, 100n * USDC)])
    expect([a, b, sent]).toEqual([1_000_000n * USDC, 1_000_000n * USDC, 'sig'])
    expect(most).toBe(1)
  })

  it('waits for a withdrawal the rail has not indexed yet to show in the balance', async () => {
    const session = await open()
    const amount = 100n * USDC
    const gross = grossFor(amount, sdkFee)
    sdk.pending = true
    vi.useFakeTimers()
    let done = false
    const sending = session.withdrawTo(aliasAddress, amount).then(() => (done = true))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(done).toBe(false)
    sdk.spent.add(String(1_000_000n * USDC))
    sdk.notes.push(1_000_000n * USDC - gross)
    await vi.advanceTimersByTimeAsync(3_000)
    await sending
    expect(done).toBe(true)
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
    const depositTx = (loaded: PublicKey, table = RAIL_TABLE, blockhash = BLOCKHASH.blockhash) => {
      const instruction = new TransactionInstruction({
        programId: SystemProgram.programId,
        keys: [
          { pubkey: main, isSigner: true, isWritable: true },
          { pubkey: loaded, isSigner: false, isWritable: true },
        ],
      })
      const message = new TransactionMessage({ payerKey: main, recentBlockhash: blockhash, instructions: [instruction] })
      return new VersionedTransaction(message.compileToV0Message([new AddressLookupTableAccount({ key: table, state: lookupState([key(), loaded]) })]))
    }
    const sdkDeposits = (build: (blockhash: string) => VersionedTransaction, call = sdk.depositSPL) =>
      call.mockImplementationOnce(async (params) => {
        await sdk.unspentNotes(params)
        const { blockhash } = await params.connection.getLatestBlockhash()
        await params.transactionSigner(build(blockhash))
        const units = params.base_units ?? params.amount_in_lamports
        sdk.relayed.push(units)
        sdk.notes.push(BigInt(units))
        return { tx: 'deposit-sig', indexingPending: sdk.pending }
      })
    const railAccount = () => {
      const account = key()
      tables[RAIL_TABLE.toBase58()] = [key(), account]
      return account
    }
    const refusedUnsigned = async (deposit: Promise<string>, message: string) => {
      await expect(deposit).rejects.toMatchObject({ outcome: 'failed', message: expect.stringContaining(message) })
      expect(signed).toHaveLength(0)
      expect(sdk.relayed).toEqual([])
    }

    beforeEach(() => {
      sdk.notes = []
    })

    it('signs a fresh-plan deposit over the owner RPC, records its signature and expiry before relaying, with no referrer', async () => {
      const account = railAccount()
      sdkDeposits((blockhash) => depositTx(account, RAIL_TABLE, blockhash))
      const session = await open()
      const order: string[] = []
      expect(await session.deposit(10n * USDC, async (s) => void order.push(`noted ${s.signature} ${s.lastValidBlockHeight}`))).toBe('deposit-sig')
      expect(order).toEqual([`noted ${getBase58Decoder().decode(SIGNATURE)} ${BLOCKHASH.lastValidBlockHeight}`])
      expect(sdk.relayed).toEqual([10_000_000])
      const call = sdk.depositSPL.mock.calls[0]![0]
      expect(call.connection.rpcEndpoint).toBe(ownerRpc.rpcEndpoint)
      expect(call).not.toHaveProperty('referrer')
    })

    it('does not relay a deposit whose signature could not be recorded', async () => {
      sdkDeposits((blockhash) => depositTx(railAccount(), RAIL_TABLE, blockhash))
      const failing = async () => {
        throw new Error('QuotaExceededError')
      }
      await expect((await open()).deposit(10n * USDC, failing)).rejects.toMatchObject({ outcome: 'failed' })
      expect(sdk.relayed).toEqual([])
    })

    it('refuses before the owner signs when the plan key already has notes, without asking the owner RPC, and keeps them in the balance', async () => {
      sdk.notes = [5n * USDC]
      sdkDeposits((blockhash) => depositTx(railAccount(), RAIL_TABLE, blockhash))
      const session = await open()
      await refusedUnsigned(session.deposit(10n * USDC, onSigned), 'already has rail notes')
      expect(ownerRpc.getMultipleAccountsInfo).not.toHaveBeenCalled()
      expect(await session.balance()).toBe(5n * USDC)
    })

    describe('note scan', () => {
      const TREES = {
        USDC: { address: 'EWLATxsYVfC9asoDqUPvsFTkvKyFtHKFWfJ7WGigHaxp', size: 110_512, range: 'https://api3.privacycash.org/utxos/range?token=usdc&start=', call: sdk.depositSPL },
        SOL: { address: '6VVKJ44WTJGCksTGJHjf1kJWZaMf9Nswgj6w7Dtrw55D', size: 920_246, range: 'https://api3.privacycash.org/utxos/range?start=', call: sdk.deposit },
      }
      let ranges: string[]

      beforeEach(() => {
        ranges = []
        ownerRpc.getAccountInfo.mockImplementation(async (tree: PublicKey, commitment: string) => {
          const found = Object.values(TREES).find(({ address }) => address === tree.toBase58())
          if (commitment !== 'finalized' || !found) return null
          const data = Buffer.alloc(4136)
          data.writeBigUInt64LE(BigInt(found.size), 40)
          return { data }
        })
        const config = globalThis.fetch
        vi.stubGlobal('fetch', async (url: string) => {
          if (!url.startsWith('https://api3.privacycash.org/utxos/range')) return config(url)
          ranges.push(url)
          return Response.json({ encrypted_outputs: [], hasMore: false, total: 1_000_000 })
        })
      })

      const realScan = (token: 'USDC' | 'SOL') =>
        TREES[token].call.mockImplementationOnce(async (params) => {
          const real = await vi.importActual<typeof import('privacycash/utils')>('privacycash/utils')
          const encryptionService = new real.EncryptionService()
          encryptionService.deriveEncryptionKeyFromSignature(new Uint8Array(64).fill(1))
          const scan = { ...params, encryptionService }
          await (token === 'USDC' ? real.getUtxosSPL(scan) : real.getUtxos(scan))
          await params.transactionSigner(depositTx(railAccount(), RAIL_TABLE, (await params.connection.getLatestBlockhash()).blockhash))
          return { tx: 'deposit-sig' }
        })

      it.each(['USDC', 'SOL'] as const)("starts the SDK's scan of a plan's first %s deposit at the finalized tree size, not the start of history", async (token) => {
        realScan(token)
        const session = await privacyCash.open(owner, options({ token }))
        expect(await session.deposit(30_000_000n, onSigned, undefined, true)).toBe('deposit-sig')
        const { size, range, call } = TREES[token]
        expect(ranges).toEqual([`${range}${size}&end=${size + 20_000}`])
        expect(ownerRpc.getAccountInfo.mock.invocationCallOrder[0]).toBeLessThan(call.mock.invocationCallOrder[0]!)
      })

      it.each([
        ['USDC', false],
        ['SOL', undefined],
      ] as const)('scans a %s deposit that may follow a signed one from the start of history', async (token, firstTry) => {
        realScan(token)
        const session = await privacyCash.open(owner, options({ token }))
        expect(await session.deposit(30_000_000n, onSigned, undefined, firstTry)).toBe('deposit-sig')
        expect(ranges).toEqual([`${TREES[token].range}0&end=20000`])
        expect(ownerRpc.getAccountInfo).not.toHaveBeenCalled()
      })

      it('deposits nothing when the tree size cannot be read', async () => {
        ownerRpc.getAccountInfo.mockResolvedValue(null)
        realScan('USDC')
        await refusedUnsigned((await open()).deposit(30_000_000n, onSigned, undefined, true), 'not found')
        expect(sdk.depositSPL).not.toHaveBeenCalled()
      })
    })

    it('never lets the main wallet sign a deposit that loads the alias through a lookup table', async () => {
      tables[RAIL_TABLE.toBase58()] = [key(), alias]
      sdkDeposits((blockhash) => depositTx(alias, RAIL_TABLE, blockhash))
      await refusedUnsigned((await open()).deposit(10n * USDC, onSigned), alias.toBase58())
    })

    it("refuses a deposit that loads the alias's USDC account when only the alias address was kept out", async () => {
      const [, aliasUsdc] = await walletLinks(aliasAddress)
      const loaded = new PublicKey(aliasUsdc!)
      tables[RAIL_TABLE.toBase58()] = [key(), loaded]
      sdkDeposits((blockhash) => depositTx(loaded, RAIL_TABLE, blockhash))
      await refusedUnsigned((await open()).deposit(10n * USDC, onSigned), aliasUsdc!)
    })

    it("refuses a lookup table other than the rail's", async () => {
      const other = key()
      const loaded = key()
      tables[other.toBase58()] = [key(), loaded]
      sdkDeposits((blockhash) => depositTx(loaded, other, blockhash))
      await refusedUnsigned((await open()).deposit(10n * USDC, onSigned), other.toBase58())
      expect(ownerRpc.getAddressLookupTable).not.toHaveBeenCalledWith(other)
    })

    it("refuses when the rail's lookup table cannot be fetched", async () => {
      delete tables[RAIL_TABLE.toBase58()]
      sdkDeposits((blockhash) => depositTx(key(), RAIL_TABLE, blockhash))
      await refusedUnsigned((await open()).deposit(10n * USDC, onSigned), 'not found')
    })

    it('refuses a deposit built on a blockhash the adapter did not fetch, so its expiry is known', async () => {
      sdkDeposits(() => depositTx(railAccount(), RAIL_TABLE, key().toBase58()))
      await refusedUnsigned((await open()).deposit(10n * USDC, onSigned), 'blockhash')
    })

    it('refuses to relay a deposit the wallet changed while signing', async () => {
      sdkDeposits((blockhash) => depositTx(railAccount(), RAIL_TABLE, blockhash))
      vi.spyOn(owner, 'signTransaction').mockImplementationOnce(async (tx) => {
        tx.message.compiledInstructions.push({ programIdIndex: 0, accountKeyIndexes: [], data: new Uint8Array([1]) })
        return tx
      })
      await expect((await open()).deposit(10n * USDC, onSigned)).rejects.toMatchObject({ outcome: 'failed', message: expect.stringContaining('changed') })
      expect(noted).toEqual([])
      expect(sdk.relayed).toEqual([])
    })

    const LIGHTHOUSE = new PublicKey('L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95')
    const walletEdits = (edit: (instructions: TransactionInstruction[]) => TransactionInstruction[], change: { blockhash?: string; payer?: PublicKey } = {}) =>
      vi.spyOn(owner, 'signTransaction').mockImplementationOnce(async (tx) => {
        const lookups = await Promise.all(tx.message.addressTableLookups.map(async ({ accountKey }) => (await ownerRpc.getAddressLookupTable(accountKey)).value!))
        const message = TransactionMessage.decompile(tx.message, { addressLookupTableAccounts: lookups })
        const edited = new VersionedTransaction(
          new TransactionMessage({
            payerKey: change.payer ?? message.payerKey,
            recentBlockhash: change.blockhash ?? message.recentBlockhash,
            instructions: edit(message.instructions),
          }).compileToV0Message(lookups),
        )
        edited.signatures[0] = new Uint8Array(64).fill(7)
        return edited
      })
    const repoint = (from: PublicKey, to: Partial<{ pubkey: PublicKey; isWritable: boolean }>) => (instructions: TransactionInstruction[]) =>
      instructions.map((i) => new TransactionInstruction({ ...i, keys: i.keys.map((k) => (k.pubkey.equals(from) ? { ...k, ...to } : k)) }))
    const lighthouse = (account: PublicKey) => new TransactionInstruction({ programId: LIGHTHOUSE, keys: [{ pubkey: account, isSigner: false, isWritable: false }], data: Buffer.from([1, 2]) })

    it('relays a deposit the wallet signed with its own priority fee and Lighthouse checks, recording the signed tx', async () => {
      let relayed: VersionedTransaction | undefined
      const account = railAccount()
      sdk.depositSPL.mockImplementationOnce(async (params) => {
        const { blockhash } = await params.connection.getLatestBlockhash()
        relayed = await params.transactionSigner(depositTx(account, RAIL_TABLE, blockhash))
        return { tx: 'deposit-sig', indexingPending: false }
      })
      walletEdits((instructions) => [
        ...instructions,
        ComputeBudgetProgram.setComputeUnitLimit({ units: 300_000 }),
        ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000 }),
        lighthouse(main),
      ])
      expect(await (await open()).deposit(10n * USDC, onSigned)).toBe('deposit-sig')
      expect(relayed!.message.compiledInstructions).toHaveLength(4)
      expect(noted).toEqual([{ signature: getBase58Decoder().decode(new Uint8Array(64).fill(7)), lastValidBlockHeight: BLOCKHASH.lastValidBlockHeight }])
    })

    let railed: PublicKey
    it.each<[string, Parameters<typeof walletEdits>, string]>([
      ['adds a Lighthouse check on the alias', [(instructions) => [...instructions, lighthouse(alias)]], 'linked address'],
      ['adds a transfer', [(instructions) => [...instructions, SystemProgram.transfer({ fromPubkey: main, toPubkey: key(), lamports: 1 })]], 'changed'],
      ['changes the deposit', [(instructions) => instructions.map((i) => new TransactionInstruction({ ...i, data: Buffer.from([9]) }))], 'changed'],
      ['moves the deposit to another blockhash', [(instructions) => instructions, { blockhash: key().toBase58() }], 'changed'],
      ['has someone else pay for it', [(instructions) => instructions, { payer: key() }], 'changed'],
      ['points the deposit at another account of the rail table', [(instructions) => repoint(railed, { pubkey: tables[RAIL_TABLE.toBase58()]![0]! })(instructions)], 'changed'],
      ['makes a deposit account read-only', [(instructions) => repoint(railed, { isWritable: false })(instructions)], 'changed'],
    ])('refuses to relay a deposit when the wallet %s while signing', async (_, edit, message) => {
      railed = railAccount()
      sdkDeposits((blockhash) => depositTx(railed, RAIL_TABLE, blockhash))
      walletEdits(...edit)
      await expect((await open()).deposit(10n * USDC, onSigned)).rejects.toMatchObject({ outcome: 'failed', message: expect.stringContaining(message) })
      expect(noted).toEqual([])
      expect(sdk.relayed).toEqual([])
    })

    it('treats a refused deposit as unknown since the signed tx may still land', async () => {
      sdk.depositSPL.mockRejectedValueOnce(new Error('Service rejected'))
      await expect((await open()).deposit(10n * USDC, onSigned)).rejects.toMatchObject({ outcome: 'unknown' })
    })

    it("returns a deposit the rail is still indexing without scanning notes on the recipient RPC", async () => {
      sdk.pending = true
      sdkDeposits((blockhash) => depositTx(railAccount(), RAIL_TABLE, blockhash))
      expect(await (await open()).deposit(10n * USDC, onSigned)).toBe('deposit-sig')
      expect(recipientRpc.getMultipleAccountsInfo).not.toHaveBeenCalled()
    })

    describe('SOL', () => {
      const solSession = () => privacyCash.open(owner, options({ token: 'SOL' }))

      it('deposits lamports through the SOL call, never the USDC one', async () => {
        sdkDeposits((blockhash) => depositTx(railAccount(), RAIL_TABLE, blockhash), sdk.deposit)
        expect(await (await solSession()).deposit(30_000_000n, onSigned)).toBe('deposit-sig')
        expect(sdk.deposit.mock.calls[0]![0].amount_in_lamports).toBe(30_000_000)
        expect(sdk.depositSPL).not.toHaveBeenCalled()
      })

      it('guards a SOL deposit exactly like a USDC one', async () => {
        tables[RAIL_TABLE.toBase58()] = [key(), alias]
        sdkDeposits((blockhash) => depositTx(alias, RAIL_TABLE, blockhash), sdk.deposit)
        await refusedUnsigned((await solSession()).deposit(30_000_000n, onSigned), alias.toBase58())
      })
    })

    it('refuses an amount the SDK would round as a float', async () => {
      await expect((await open()).deposit(2n ** 53n + 1n, onSigned)).rejects.toMatchObject({ outcome: 'failed', message: expect.stringContaining('out of range') })
      expect(sdk.depositSPL).not.toHaveBeenCalled()
    })
  })
})

function lookupState(addresses: PublicKey[]) {
  return { deactivationSlot: BigInt('18446744073709551615'), lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, addresses }
}
