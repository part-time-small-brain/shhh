import { noteKeyMessage, planFunding, walletLinks } from '@shhh/core'
import {
  type Address,
  createKeyPairSignerFromPrivateKeyBytes,
  getBase58Decoder,
  getSignatureFromTransaction,
  getTransactionDecoder,
  getTransactionEncoder,
  type KeyPairSigner,
  signBytes,
  signTransactionWithSigners,
  type TransactionModifyingSigner,
} from '@solana/kit'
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
import { cloak } from './cloak.ts'
import { RailError, type RailOwner, type Signed } from './rail.ts'

type Rpc = { endpoint: string; getAccountInfo: (account: string, config?: object) => { send: () => Promise<unknown> }; getLatestBlockhash: () => { send: () => Promise<{ value: { blockhash: string; lastValidBlockHeight: bigint } }> } }

const sdk = vi.hoisted(() => {
  class SettlementVerificationError extends Error {
    constructor(
      message: string,
      readonly outcome: string,
      readonly signature: string | null,
    ) {
      super(message)
    }
  }
  class UtxoAlreadySpentError extends Error {}
  class RiskQuoteRefusedError extends Error {
    constructor(readonly retryable: boolean) {
      super('blocked_address')
    }
  }
  return {
    SettlementVerificationError,
    UtxoAlreadySpentError,
    RiskQuoteRefusedError,
    fixedFee: 450_000n,
    notes: [] as bigint[],
    pending: 0,
    seeds: [] as Uint8Array[],
    registered: [] as { relay: string; owner: string; nk: Uint8Array }[],
    registerMessage: undefined as ((owner: string, nk: string) => string) | undefined,
    asked: [] as string[],
    scans: [] as string[],
    relayed: [] as bigint[],
    transact: vi.fn(),
    partialWithdraw: vi.fn(),
  }
})

vi.mock('@cloak.dev/sdk', () => ({
  CLOAK_PRODUCTION_RELAY_URL: 'https://api.cloak.ag',
  CLOAK_PROGRAM_ID: 'zh1eLd6rSphLejbFfJEneUwzHRfMKxgzrgkfwA6qRkW',
  SettlementVerificationError: sdk.SettlementVerificationError,
  UtxoAlreadySpentError: sdk.UtxoAlreadySpentError,
  riskQuoteRefusalOf: (error: unknown) => (error instanceof sdk.RiskQuoteRefusedError ? error : undefined),
  createCloakRpc: (endpoint: string) => ({
    endpoint,
    getAccountInfo: (account: string) => {
      sdk.asked.push(account)
      return { send: async () => ({ value: null }) }
    },
    getLatestBlockhash: () => ({ send: async () => ({ value: { blockhash: BLOCKHASH.blockhash, lastValidBlockHeight: BigInt(BLOCKHASH.lastValidBlockHeight) } }) }),
  }),
  deriveSpendKey: (seed: Uint8Array) => {
    sdk.seeds.push(seed)
    return { sk_spend: seed }
  },
  deriveUtxoKeypairFromSpendKey: async (sk: Uint8Array) => ({ privateKey: BigInt(`0x${Buffer.from(sk).toString('hex')}`), publicKey: 1n }),
  getNkFromUtxoPrivateKey: (privateKey: bigint) => Buffer.from(privateKey.toString(16).padStart(64, '0'), 'hex'),
  registerViewingKey: async (relay: string, owner: string, nk: Uint8Array, signMessage: (m: Uint8Array) => Promise<Uint8Array>) => {
    const text = sdk.registerMessage?.(owner, Buffer.from(nk).toString('hex')) ?? `CLOAK_VIEWING_KEY_REGISTER\n${owner}\n00000000-0000-4000-8000-000000000000\n${Buffer.from(nk).toString('hex')}`
    await signMessage(new TextEncoder().encode(text))
    sdk.registered.push({ relay, owner, nk })
  },
  readPoolFeeConfig: async () => ({ fixedFee: sdk.fixedFee, variableNumerator: 3n, variableDenominator: 1000n }),
  recoverNotesFromIndex: async ({ connection }: { connection: Rpc }) => {
    sdk.scans.push(connection.endpoint)
    return { notes: sdk.notes.map((amount) => ({ utxo: { amount, mintAddress: USDC_MINT } })), pending: sdk.pending }
  },
  createRecoverableDepositUtxo: async ({ amount }: { amount: bigint }) => ({ utxo: { amount }, noteSalt: 7n }),
  transact: sdk.transact,
  partialWithdraw: sdk.partialWithdraw,
}))

const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const CLOAK_PROGRAM = new PublicKey('zh1eLd6rSphLejbFfJEneUwzHRfMKxgzrgkfwA6qRkW')
const CLOAK_TABLE = new PublicKey('329p1x7iBASenvrerfEcBML4irzJph7dCbCR6yRemAxz')
const SUPPLEMENTAL_TABLE = new PublicKey('DJMC2S5QoQU7aXMYpFcAtTbw1i2aCKjAdhAhzJdm9b7A')
const RELAY = new PublicKey('5nNamRwUKNUCK272DkjaMWtghCBLwFSaGiLU5oCdwYJr')
const RELAY_ASK_TEXT = `CLOAK_RELAY_REQUEST_AUTH_V1\n/transact\n${CLOAK_PROGRAM.toBase58()}\n00000000-0000-4000-8000-000000000000\n1700000000\n${'00'.repeat(32)}`
const RELAY_ASK = new TextEncoder().encode(RELAY_ASK_TEXT)
const USDC = 1_000_000n
const ORIGIN = 'https://app.shhh.markets'
const key = () => Keypair.generate().publicKey
const BLOCKHASH = { blockhash: key().toBase58(), lastValidBlockHeight: 1_234 }
const SIGNATURE = new Uint8Array(64).fill(9)
const cloakFee = (gross: bigint) => sdk.fixedFee + (gross * 3n) / 1000n

describe('cloak adapter', () => {
  let mainKey: KeyPairSigner
  let main: PublicKey
  const alias = key()
  const aliasAddress = alias.toBase58() as Address
  let signed: VersionedTransaction[]
  let messages: Uint8Array[]
  let tables: Record<string, PublicKey[]>
  let authorities: Record<string, PublicKey>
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
    getAddressLookupTable: vi.fn(async (k: PublicKey) => {
      const addresses = tables[k.toBase58()]
      return { value: addresses ? new AddressLookupTableAccount({ key: k, state: lookupState(addresses, authorities[k.toBase58()]) }) : null }
    }),
  }
  const recipientRpc = { rpcEndpoint: 'https://recipient.example' }
  const options = (overrides = {}) => ({
    connections: { owner: ownerRpc as unknown as Connection, recipient: recipientRpc as unknown as Connection },
    keyBasePath: '',
    keepOut: [aliasAddress],
    origin: ORIGIN,
    plan: 'p1',
    token: 'USDC' as const,
    ...overrides,
  })
  const open = (plan = 'p1') => cloak.open(owner, options({ plan }))
  const relayRequests = () => messages.filter((m) => new TextDecoder().decode(m).startsWith('CLOAK_RELAY_REQUEST_AUTH_V1'))

  beforeAll(async () => {
    mainKey = await createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(32).fill(3))
    main = new PublicKey(mainKey.address)
  })

  beforeEach(() => {
    signed = []
    messages = []
    tables = { [CLOAK_TABLE.toBase58()]: [key(), key()], [SUPPLEMENTAL_TABLE.toBase58()]: [key(), key()] }
    authorities = { [CLOAK_TABLE.toBase58()]: RELAY, [SUPPLEMENTAL_TABLE.toBase58()]: RELAY }
    noted = []
    sdk.fixedFee = 450_000n
    sdk.notes = [1_000_000n * USDC]
    sdk.pending = 0
    sdk.seeds = []
    sdk.registered = []
    sdk.registerMessage = undefined
    sdk.asked = []
    sdk.scans = []
    sdk.relayed = []
    sdk.transact.mockReset()
    sdk.partialWithdraw.mockReset()
    sdk.partialWithdraw.mockImplementation(async (inputs: { amount: bigint }[], _to: string, gross: bigint, opts: { signMessage: (m: Uint8Array) => Promise<Uint8Array> }) => {
      await opts.signMessage(RELAY_ASK)
      sdk.relayed.push(gross)
      const spent = inputs.reduce((sum, note) => sum + note.amount, 0n)
      sdk.notes = [...sdk.notes.filter((note) => !inputs.some((input) => input.amount === note)), spent - gross].filter((note) => note > 0n)
      return { signature: 'sig' }
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('keys each plan from a verified signature over a message bound to our origin, the owner and the plan, and registers that key for the owner on first use', async () => {
    await (await open('plan-a')).withdrawTo(aliasAddress, 10n * USDC)
    await (await open('plan-b')).withdrawTo(aliasAddress, 10n * USDC)
    const texts = messages.map((m) => new TextDecoder().decode(m)).filter((t) => !t.startsWith('CLOAK_'))
    expect(texts[0]).toBe(new TextDecoder().decode(noteKeyMessage(ORIGIN, mainKey.address, 'plan-a')))
    expect(texts.filter((t) => t.includes('plan plan-b'))).toHaveLength(2)
    const digest = async (m: Uint8Array) => new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(await signBytes(mainKey.keyPair.privateKey, m))))
    expect(sdk.seeds).toEqual([await digest(noteKeyMessage(ORIGIN, mainKey.address, 'plan-a')), await digest(noteKeyMessage(ORIGIN, mainKey.address, 'plan-b'))])
    expect(sdk.registered.map(({ relay, owner: who }) => [relay, who])).toEqual([
      ['https://api.cloak.ag', mainKey.address],
      ['https://api.cloak.ag', mainKey.address],
    ])
    expect(Buffer.from(sdk.registered[0]!.nk).equals(Buffer.from(sdk.registered[1]!.nk))).toBe(false)
  })

  it('tells Cloak nothing on preview: no key registration until the first deposit or withdrawal, then once per session', async () => {
    const session = await open()
    await session.terms()
    await session.balance()
    expect(sdk.registered).toHaveLength(0)
    await session.withdrawTo(aliasAddress, 10n * USDC)
    await session.withdrawTo(aliasAddress, 10n * USDC)
    expect(sdk.registered).toHaveLength(1)
  })

  it.each([
    ['a key registration', (owner: string) => `CLOAK_VIEWING_KEY_REGISTER\n${owner}\n00000000-0000-4000-8000-000000000000\n${'ab'.repeat(32)}`],
    ['a relay request for another program', () => RELAY_ASK_TEXT.replace(CLOAK_PROGRAM.toBase58(), key().toBase58())],
    ['a relay request with an extra line', () => `${RELAY_ASK_TEXT}\nmore`],
    ['a relay request with a nonce that is not a UUID', () => RELAY_ASK_TEXT.replace('00000000-0000-4000-8000-000000000000', 'nonce')],
  ])('signs nothing but exact relay requests while withdrawing, so the SDK cannot slip in %s', async (_, ask) => {
    sdk.partialWithdraw.mockImplementationOnce(async (_inputs: unknown, _to: string, _gross: bigint, opts: { signMessage: (m: Uint8Array) => Promise<Uint8Array> }) => {
      await opts.signMessage(new TextEncoder().encode(ask(mainKey.address)))
      return { signature: 'sig' }
    })
    await expect((await open()).withdrawTo(aliasAddress, 10n * USDC)).rejects.toMatchObject({ outcome: 'failed', message: expect.stringContaining('only signs its relay request') })
    expect(messages.map((m) => new TextDecoder().decode(m)).filter((m) => m.includes('ab'.repeat(32)))).toEqual([])
  })

  it.each([
    ['another key', (owner: string) => `CLOAK_VIEWING_KEY_REGISTER\n${owner}\n00000000-0000-4000-8000-000000000000\n${'ab'.repeat(32)}`],
    ['another owner', (_: string, nk: string) => `CLOAK_VIEWING_KEY_REGISTER\n${aliasAddress}\n00000000-0000-4000-8000-000000000000\n${nk}`],
    ['a nonce that is not a v4 UUID', (owner: string, nk: string) => `CLOAK_VIEWING_KEY_REGISTER\n${owner}\n00000000-0000-1000-8000-000000000000\n${nk}`],
    ['an extra line', (owner: string, nk: string) => `CLOAK_VIEWING_KEY_REGISTER\n${owner}\n00000000-0000-4000-8000-000000000000\n${nk}\nmore`],
    ['a leading line', (owner: string, nk: string) => `OTHER\nCLOAK_VIEWING_KEY_REGISTER\n${owner}\n00000000-0000-4000-8000-000000000000\n${nk}`],
  ])("refuses to sign a key registration with %s, and sends nothing", async (_, registerMessage) => {
    sdk.registerMessage = registerMessage
    await expect((await open()).withdrawTo(aliasAddress, 10n * USDC)).rejects.toMatchObject({ outcome: 'failed', message: expect.stringContaining("other than this plan's") })
    expect(sdk.registered).toHaveLength(0)
    expect(messages).toHaveLength(2)
    expect(sdk.partialWithdraw).not.toHaveBeenCalled()
  })

  it('signs a registration whose relay nonce is in upper case, as the SDK accepts it', async () => {
    sdk.registerMessage = (owner, nk) => `CLOAK_VIEWING_KEY_REGISTER\n${owner}\nABCDEF00-0000-4000-B000-000000000000\n${nk}`
    await (await open()).withdrawTo(aliasAddress, 10n * USDC)
    expect(sdk.registered).toHaveLength(1)
  })

  it.each([
    ['nothing to keep out', { keepOut: [] }, 'keepOut is empty'],
    ['a SOL plan', { token: 'SOL' }, 'USDC only'],
    ['a plan id that injects a line', { plan: 'p1\nURI: https://evil.example' }, 'bad plan id'],
  ])('refuses %s before asking the owner to sign or telling Cloak anything', async (_, overrides, error) => {
    await expect(cloak.open(owner, options(overrides) as Parameters<typeof cloak.open>[1])).rejects.toThrow(error)
    expect(messages).toHaveLength(0)
    expect(sdk.registered).toHaveLength(0)
  })

  it('refuses a wallet that signs non-deterministically before deriving a key', async () => {
    let calls = 0
    const flaky = { ...owner, address: mainKey.address, signMessage: async (m: Uint8Array) => (calls++ ? new Uint8Array(64).fill(1) : signBytes(mainKey.keyPair.privateKey, m)) }
    await expect(cloak.open(flaky, options())).rejects.toThrow('non-deterministically')
    expect(sdk.seeds).toHaveLength(0)
  })

  it('lands every planned chunk exactly under the pool fee math, over the recipient RPC, signed by the owner, with no affiliate code', async () => {
    const session = await open()
    for (const level of ['fast', 'max'] as const) {
      for (const { amount } of planFunding(10_000n * USDC, level, await session.terms())) {
        await expect(session.withdrawTo(aliasAddress, amount)).resolves.toBe('sig')
        const [, to, gross, opts] = sdk.partialWithdraw.mock.calls.at(-1)!
        expect(gross - cloakFee(gross)).toBe(amount)
        expect(to).toBe(aliasAddress)
        expect(opts.connection.endpoint).toBe(recipientRpc.rpcEndpoint)
        expect(opts.walletPublicKey).toBe(mainKey.address)
        expect(opts.expectedMint).toBe(USDC_MINT)
        expect(opts).not.toHaveProperty('affiliateCode')
      }
    }
    expect(relayRequests()).toHaveLength(sdk.partialWithdraw.mock.calls.length)
  })

  it('prompts the owner twice at most on stale roots and reports the final stale-root error as unknown, since the SDK can overwrite an unresolved first request', async () => {
    sdk.partialWithdraw.mockImplementationOnce(async (_inputs, _to, _gross, opts) => {
      for (let attempt = 0; attempt <= opts.maxRootRetries; attempt++) await opts.signMessage(RELAY_ASK)
      throw new Error(`Transaction failed after ${opts.maxRootRetries + 1} retries: Relay error: {"error":"RootNotFound"}`)
    })
    expect(await (await open()).withdrawTo(aliasAddress, 10n * USDC).catch((e) => e)).toMatchObject({ outcome: 'unknown' })
    expect(relayRequests()).toHaveLength(2)
  })

  it('grosses up with the fee read at send time, not the one planned with', async () => {
    sdk.fixedFee = 400_000n
    const session = await open()
    const chunks = planFunding(1_000n * USDC, 'max', await session.terms())
    sdk.fixedFee = 470_000n
    for (const { amount } of chunks) await session.withdrawTo(aliasAddress, amount)
    expect(sdk.relayed.map((gross) => gross - cloakFee(gross))).toEqual(chunks.map((c) => c.amount))
  })

  it('refuses to withdraw to the depositing wallet or its USDC account', async () => {
    const session = await open()
    for (const to of await walletLinks(mainKey.address)) {
      await expect(session.withdrawTo(to, 2n * USDC)).rejects.toMatchObject({ outcome: 'failed' })
    }
    expect(sdk.partialWithdraw).not.toHaveBeenCalled()
  })

  it('refuses when the two largest notes fall short, so the SDK never merges notes behind extra relay requests', async () => {
    sdk.notes = [40n * USDC, 41n * USDC, 42n * USDC]
    const session = await open()
    expect(await session.balance()).toBe(123n * USDC)
    await expect(session.withdrawTo(aliasAddress, 99n * USDC)).rejects.toMatchObject({ outcome: 'failed' })
    expect(sdk.partialWithdraw).not.toHaveBeenCalled()
    await session.withdrawTo(aliasAddress, 50n * USDC)
    expect(sdk.partialWithdraw.mock.calls[0]![0].map((note: { amount: bigint }) => note.amount)).toEqual([42n * USDC, 41n * USDC])
  })

  it('reads notes and fees on the recipient RPC only', async () => {
    const session = await open()
    await session.balance()
    await session.terms()
    await session.withdrawTo(aliasAddress, 10n * USDC)
    expect(new Set(sdk.scans)).toEqual(new Set([recipientRpc.rpcEndpoint]))
  })

  it('waits for the index to show the withdrawal before returning, else reports it unknown with its tx', async () => {
    const session = await open()
    const index = sdk.notes
    sdk.partialWithdraw.mockImplementationOnce(async (_inputs, _to, _gross, opts) => {
      await opts.signMessage(RELAY_ASK)
      return { signature: 'slow-sig' }
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })
    let settled = false
    const result = session.withdrawTo(aliasAddress, 10n * USDC).catch((e) => e).finally(() => (settled = true))
    // Signing is real WebCrypto work, so let it finish between fake polls.
    while (!settled) {
      await vi.advanceTimersByTimeAsync(10_000)
      await new Promise((resolve) => setImmediate(resolve))
    }
    expect(await result).toMatchObject({ outcome: 'unknown', tx: 'slow-sig' })
    expect(sdk.notes).toBe(index)
  })

  describe('withdrawal outcomes', () => {
    const fails = (error: unknown, signs: number) =>
      sdk.partialWithdraw.mockImplementationOnce(async (_inputs, _to, _gross, opts) => {
        for (let i = 0; i < signs; i++) await opts.signMessage(RELAY_ASK)
        throw error
      })
    const tooSlow =
      'The wallet approval took 290 seconds, and Cloak requests stay valid for 300 seconds from the moment they are signed (15 of those are held back for the request to reach the network). The timestamp is inside the signature, so it cannot be refreshed without your approval again. NOTHING WAS SUBMITTED and no funds moved. Start the same operation again and approve the prompt when it appears.'

    it.each([
      ['a final screening refusal', new sdk.RiskQuoteRefusedError(false), 'refused'],
      ['a screening outage', new sdk.RiskQuoteRefusedError(true), 'failed'],
      ['an RPC error', new Error('fetch failed'), 'failed'],
      ['an already spent note', new sdk.UtxoAlreadySpentError('spent'), 'unknown'],
    ])('maps %s before the owner signed the relay request', async (_, error, outcome) => {
      fails(error, 0)
      const thrown = await (await open()).withdrawTo(aliasAddress, 10n * USDC).catch((e) => e)
      expect(thrown).toBeInstanceOf(RailError)
      expect(thrown.outcome).toBe(outcome)
    })

    it.each([
      ['a relay error', new Error('Relay returned 500'), 1, 'unknown', undefined],
      ['an approval too slow for the relay', new Error(tooSlow), 1, 'failed', undefined],
      ['an approval too slow for the re-proof after a stale-root request', new Error(tooSlow), 2, 'unknown', undefined],
      ['a relay error quoting the SDK', new Error(`Relay error: {"error":"${tooSlow}"}`), 1, 'unknown', undefined],
      ['a tx that failed on chain', new sdk.SettlementVerificationError('failed', 'failed', 'failed-sig'), 1, 'failed', 'failed-sig'],
      ['a tx that landed without an answer', new sdk.SettlementVerificationError('landed', 'landed', 'landed-sig'), 1, 'unknown', 'landed-sig'],
      ['a tx not landed yet', new sdk.SettlementVerificationError('not landed', 'not-landed', 'late-sig'), 1, 'unknown', 'late-sig'],
      ['an unresolved outcome', new sdk.SettlementVerificationError('?', 'unknown', null), 1, 'unknown', undefined],
    ])('maps %s after the owner signed the relay request', async (_, error, signs, outcome, tx) => {
      fails(error, signs)
      const thrown = await (await open()).withdrawTo(aliasAddress, 10n * USDC).catch((e) => e)
      expect(thrown).toMatchObject({ outcome, tx })
    })
  })

  it('runs one note scan or withdrawal at a time per session', async () => {
    let inFlight = 0
    let most = 0
    sdk.partialWithdraw.mockImplementation(async (_inputs, _to, gross, opts) => {
      most = Math.max(most, ++inFlight)
      await opts.signMessage(RELAY_ASK)
      await new Promise((resolve) => setTimeout(resolve, 5))
      sdk.notes = [sdk.notes[0]! - gross]
      inFlight--
      return { signature: 'sig' }
    })
    const session = await open()
    await Promise.all([session.withdrawTo(aliasAddress, 10n * USDC), session.withdrawTo(aliasAddress, 20n * USDC), session.balance()])
    expect(most).toBe(1)
  })

  describe('deposit', () => {
    const depositTx = (loaded: PublicKey, table = CLOAK_TABLE, blockhash = BLOCKHASH.blockhash, program = CLOAK_PROGRAM) => {
      const instruction = new TransactionInstruction({
        programId: program,
        keys: [
          { pubkey: main, isSigner: true, isWritable: true },
          { pubkey: loaded, isSigner: false, isWritable: true },
        ],
      })
      const message = new TransactionMessage({ payerKey: main, recentBlockhash: blockhash, instructions: [instruction] })
      return new VersionedTransaction(message.compileToV0Message([new AddressLookupTableAccount({ key: table, state: lookupState([key(), loaded]) })]))
    }
    const sdkDeposits = (build: (blockhash: string) => VersionedTransaction, times = 1) =>
      sdk.transact.mockImplementationOnce(async (params, opts: { connection: Rpc; signer: TransactionModifyingSigner }) => {
        const { value } = await opts.connection.getLatestBlockhash().send()
        let signature = ''
        for (let i = 0; i < times; i++) {
          const tx = build(value.blockhash)
          for (const { accountKey } of tx.message.addressTableLookups) await opts.connection.getAccountInfo(accountKey.toBase58()).send()
          signature = getSignatureFromTransaction(await signedBy(opts.signer, tx))
          sdk.relayed.push(params.externalAmount)
        }
        return { signature }
      })
    const railAccount = (table = CLOAK_TABLE) => {
      const account = key()
      tables[table.toBase58()] = [key(), account]
      return account
    }
    const refusedUnsigned = async (deposit: Promise<string>, message: string) => {
      await expect(deposit).rejects.toMatchObject({ outcome: 'failed', message: expect.stringContaining(message) })
      expect(signed).toHaveLength(0)
      expect(noted).toEqual([])
      expect(sdk.relayed).toEqual([])
    }

    beforeEach(() => {
      sdk.notes = []
    })

    it('signs a fresh-plan deposit over the owner RPC and records its signature and expiry before it is sent', async () => {
      const account = railAccount()
      sdkDeposits((blockhash) => depositTx(account, CLOAK_TABLE, blockhash))
      const session = await open()
      const order: string[] = []
      const recorded = async (s: Signed) => void order.push(`noted ${s.signature} ${s.lastValidBlockHeight} after ${sdk.relayed.length} sent`)
      expect(await session.deposit(10n * USDC, recorded)).toBe(getBase58Decoder().decode(SIGNATURE))
      expect(order).toEqual([`noted ${getBase58Decoder().decode(SIGNATURE)} ${BLOCKHASH.lastValidBlockHeight} after 0 sent`])
      const [params, opts] = sdk.transact.mock.calls[0]!
      expect(params).toMatchObject({ inputUtxos: [], externalAmount: 10n * USDC, depositor: mainKey.address })
      expect(opts.connection.endpoint).toBe(ownerRpc.rpcEndpoint)
      expect(opts).toMatchObject({ relaySupplementalAlt: true, maxRootRetries: 0, chainNoteSalt: 7n, enforceViewingKeyRegistration: false })
      expect(opts).not.toHaveProperty('affiliateCode')
      expect(sdk.scans).toEqual([ownerRpc.rpcEndpoint])
    })

    it("accepts a rotated supplemental table the relay owns, so a full table doesn't stop deposits", async () => {
      const rotated = key()
      authorities[rotated.toBase58()] = RELAY
      const account = railAccount(rotated)
      sdkDeposits((blockhash) => depositTx(account, rotated, blockhash))
      await expect((await open()).deposit(10n * USDC, onSigned)).resolves.toBeTruthy()
    })

    it('accepts a deposit loading through the relay supplemental table', async () => {
      const account = railAccount(SUPPLEMENTAL_TABLE)
      sdkDeposits((blockhash) => depositTx(account, SUPPLEMENTAL_TABLE, blockhash))
      await expect((await open()).deposit(10n * USDC, onSigned)).resolves.toBeTruthy()
    })

    it('does not send a deposit whose signature could not be recorded', async () => {
      sdkDeposits((blockhash) => depositTx(railAccount(), CLOAK_TABLE, blockhash))
      const failing = async () => {
        throw new Error('QuotaExceededError')
      }
      await expect((await open()).deposit(10n * USDC, failing)).rejects.toMatchObject({ outcome: 'failed', message: 'QuotaExceededError' })
      expect(sdk.relayed).toEqual([])
    })

    it('refuses before the owner signs when the plan key already has notes, even ones the index cannot verify yet', async () => {
      sdk.pending = 1
      sdkDeposits((blockhash) => depositTx(railAccount(), CLOAK_TABLE, blockhash))
      await refusedUnsigned((await open()).deposit(10n * USDC, onSigned), 'already has rail notes')
      expect(sdk.transact).not.toHaveBeenCalled()
    })

    it('never lets the owner sign a deposit that loads the alias through a Cloak lookup table', async () => {
      tables[CLOAK_TABLE.toBase58()] = [key(), alias]
      sdkDeposits((blockhash) => depositTx(alias, CLOAK_TABLE, blockhash))
      await refusedUnsigned((await open()).deposit(10n * USDC, onSigned), alias.toBase58())
    })

    it('never asks the owner RPC about the alias when the relay names it as its lookup table, and says so after the SDK falls back to a table of its own', async () => {
      sdk.transact.mockImplementationOnce(async (_params, opts: { connection: Rpc; signer: TransactionModifyingSigner }) => {
        const { value } = await opts.connection.getLatestBlockhash().send()
        try {
          await opts.connection.getAccountInfo(alias.toBase58()).send()
        } catch {
          const ephemeral = depositTx(railAccount(), CLOAK_TABLE, value.blockhash, SystemProgram.programId)
          await signedBy(opts.signer, ephemeral)
        }
        return { signature: '' }
      })
      await refusedUnsigned((await open()).deposit(10n * USDC, onSigned), `linked address ${alias.toBase58()}`)
      expect(sdk.asked).not.toContain(alias.toBase58())
    })

    it('signs no deposit after the SDK named the alias to the owner RPC, even nested in a config it then quietly dropped', async () => {
      sdk.transact.mockImplementationOnce(async (_params, opts: { connection: Rpc; signer: TransactionModifyingSigner }) => {
        const { value } = await opts.connection.getLatestBlockhash().send()
        await Promise.resolve()
          .then(() => opts.connection.getAccountInfo(key().toBase58(), { filters: [{ memcmp: { bytes: alias.toBase58() } }] }).send())
          .catch(() => undefined)
        const deposit = depositTx(railAccount(), CLOAK_TABLE, value.blockhash)
        await signedBy(opts.signer, deposit)
        return { signature: '' }
      })
      await refusedUnsigned((await open()).deposit(10n * USDC, onSigned), `linked address ${alias.toBase58()}`)
      expect(sdk.asked).toEqual([])
    })

    it("refuses a deposit that loads the alias's USDC account when only the alias address was kept out", async () => {
      const [, aliasUsdc] = await walletLinks(aliasAddress)
      const loaded = new PublicKey(aliasUsdc!)
      tables[SUPPLEMENTAL_TABLE.toBase58()] = [key(), loaded]
      sdkDeposits((blockhash) => depositTx(loaded, SUPPLEMENTAL_TABLE, blockhash))
      await refusedUnsigned((await open()).deposit(10n * USDC, onSigned), aliasUsdc!)
    })

    it("refuses a lookup table other than Cloak's, and one that cannot be fetched", async () => {
      const other = key()
      tables[other.toBase58()] = [key(), key()]
      sdkDeposits((blockhash) => depositTx(tables[other.toBase58()]![1]!, other, blockhash))
      await refusedUnsigned((await open()).deposit(10n * USDC, onSigned), other.toBase58())
      delete tables[CLOAK_TABLE.toBase58()]
      sdkDeposits((blockhash) => depositTx(key(), CLOAK_TABLE, blockhash))
      await refusedUnsigned((await open()).deposit(10n * USDC, onSigned), 'not found')
    })

    it('refuses a deposit built on a blockhash the adapter did not fetch, so its expiry is known', async () => {
      sdkDeposits(() => depositTx(railAccount(), CLOAK_TABLE, key().toBase58()))
      await refusedUnsigned((await open()).deposit(10n * USDC, onSigned), 'blockhash')
    })

    it('refuses to sign anything but the Cloak deposit, such as a throwaway lookup table', async () => {
      sdkDeposits((blockhash) => depositTx(railAccount(), CLOAK_TABLE, blockhash, SystemProgram.programId))
      await refusedUnsigned((await open()).deposit(10n * USDC, onSigned), 'Cloak deposit')
    })

    const LIGHTHOUSE = new PublicKey('L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95')
    const WALLET_SIGNATURE = new Uint8Array(64).fill(7)
    const lighthouse = (account: PublicKey, data = Buffer.from([1, 2])) => new TransactionInstruction({ programId: LIGHTHOUSE, keys: [{ pubkey: account, isSigner: false, isWritable: false }], data })
    const walletEdits = (edit: (instructions: TransactionInstruction[]) => TransactionInstruction[]) => {
      const returned: VersionedTransaction[] = []
      vi.spyOn(owner, 'signTransaction').mockImplementationOnce(async (tx) => {
        const lookups = await Promise.all(tx.message.addressTableLookups.map(async ({ accountKey }) => (await ownerRpc.getAddressLookupTable(accountKey)).value!))
        const { payerKey, recentBlockhash, instructions } = TransactionMessage.decompile(tx.message, { addressLookupTableAccounts: lookups })
        const edited = new VersionedTransaction(new TransactionMessage({ payerKey, recentBlockhash, instructions: edit(instructions) }).compileToV0Message(lookups))
        edited.signatures[0] = WALLET_SIGNATURE
        returned.push(edited)
        return edited
      })
      return returned
    }

    it('sends exactly the deposit the wallet signed with its own priority fee and Lighthouse check, and records that signature', async () => {
      const account = railAccount()
      const sent: Uint8Array[] = []
      sdk.transact.mockImplementationOnce(async (_params, opts: { connection: Rpc; signer: TransactionModifyingSigner }) => {
        const { value } = await opts.connection.getLatestBlockhash().send()
        const signed = await signedBy(opts.signer, depositTx(account, CLOAK_TABLE, value.blockhash))
        sent.push(new Uint8Array(getTransactionEncoder().encode(signed)))
        return { signature: getSignatureFromTransaction(signed) }
      })
      const walletSigned = walletEdits((instructions) => [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000 }), ...instructions, lighthouse(main)])
      const walletSignature = getBase58Decoder().decode(WALLET_SIGNATURE)
      expect(await (await open()).deposit(10n * USDC, onSigned)).toBe(walletSignature)
      expect(sent).toEqual([walletSigned[0]!.serialize()])
      expect(noted).toEqual([{ signature: walletSignature, lastValidBlockHeight: BLOCKHASH.lastValidBlockHeight }])
    })

    it.each<[string, (instructions: TransactionInstruction[]) => TransactionInstruction[], string]>([
      ['adds a transfer', (instructions) => [...instructions, SystemProgram.transfer({ fromPubkey: main, toPubkey: key(), lamports: 1 })], 'changed'],
      ['adds a Lighthouse check on the alias', (instructions) => [...instructions, lighthouse(alias)], 'linked address'],
      ['grows the deposit past the packet limit with a Lighthouse check', (instructions) => [...instructions, lighthouse(main, Buffer.alloc(1_000))], 'exceeds limit'],
    ])('refuses a deposit when the wallet %s while signing, recording and sending nothing', async (_, edit, message) => {
      sdkDeposits((blockhash) => depositTx(railAccount(), CLOAK_TABLE, blockhash))
      walletEdits(edit)
      await expect((await open()).deposit(10n * USDC, onSigned)).rejects.toMatchObject({ outcome: 'failed', message: expect.stringContaining(message) })
      expect(noted).toEqual([])
      expect(sdk.relayed).toEqual([])
    })

    it('signs at most once per deposit and reports a retry as unknown with the first signed tx', async () => {
      sdkDeposits((blockhash) => depositTx(railAccount(), CLOAK_TABLE, blockhash), 2)
      await expect((await open()).deposit(10n * USDC, onSigned)).rejects.toMatchObject({ outcome: 'unknown', tx: getBase58Decoder().decode(SIGNATURE) })
      expect(signed).toHaveLength(1)
      expect(sdk.relayed).toHaveLength(1)
    })

    it('treats any failure after the owner signed as unknown, with the signed tx', async () => {
      sdk.transact.mockImplementationOnce(async (_params, opts: { connection: Rpc; signer: TransactionModifyingSigner }) => {
        const { value } = await opts.connection.getLatestBlockhash().send()
        const tx = depositTx(railAccount(), CLOAK_TABLE, value.blockhash)
        await signedBy(opts.signer, tx)
        throw new Error('confirmation timed out')
      })
      await expect((await open()).deposit(10n * USDC, onSigned)).rejects.toMatchObject({ outcome: 'unknown', tx: getBase58Decoder().decode(SIGNATURE) })
    })

    it('maps a screening refusal of the deposit quote, before anything is signed, to refused', async () => {
      sdk.transact.mockRejectedValueOnce(new sdk.RiskQuoteRefusedError(false))
      await expect((await open()).deposit(10n * USDC, onSigned)).rejects.toMatchObject({ outcome: 'refused' })
      expect(signed).toHaveLength(0)
    })
  })
})

function signedBy(signer: TransactionModifyingSigner, tx: VersionedTransaction) {
  return signTransactionWithSigners([signer], getTransactionDecoder().decode(tx.serialize()))
}

function lookupState(addresses: PublicKey[], authority?: PublicKey) {
  return { deactivationSlot: BigInt('18446744073709551615'), lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, addresses, ...(authority ? { authority } : {}) }
}
