import { noteKeyMessage, planFunding, walletLinks } from '@nameless/core'
import {
  AccountRole,
  type Address,
  address,
  appendTransactionMessageInstructions,
  type Blockhash,
  compileTransaction,
  createKeyPairSignerFromPrivateKeyBytes,
  createTransactionMessage,
  getBase58Decoder,
  getTransactionDecoder,
  getTransactionEncoder,
  type KeyPairSigner,
  partiallySignTransaction,
  pipe,
  setTransactionMessageConfig,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  signBytes,
} from '@solana/kit'
import { type Connection, Keypair, PublicKey } from '@solana/web3.js'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { nimbus } from './nimbus.ts'
import { RailError, type RailOwner, type Signed } from './rail.ts'

type Session = {
  sdk: { settings: { endpoints: { rpc: string } }; platform: { fetch: typeof fetch }; options: Record<string, unknown> }
  wallet: { account: unknown; signMessage: (...inputs: unknown[]) => Promise<unknown>; signTransaction: (...inputs: { transaction: Uint8Array }[]) => Promise<{ signedTransaction: Uint8Array }[]> }
  walletAddress: string
  platformWallet: string
  gatewayToken: string
}
type Context = { session: Session }

const sdk = vi.hoisted(() => {
  class FlowError extends Error {
    constructor(
      readonly reason: string,
      message: string,
    ) {
      super(message)
    }
  }
  return {
    FlowError,
    secrets: [] as Uint8Array[],
    sessions: [] as Session[],
    registered: false,
    platformWallet: '',
    balances: [] as { mint: string; state: string; total: bigint }[],
    reads: [] as string[],
    sent: [] as string[],
    register: vi.fn(),
    deposit: vi.fn(),
    withdraw: vi.fn(),
  }
})

vi.mock('@umbra-privacy/nimbus-solana-web', () => ({
  loadNimbusSdk: async (_cluster: unknown, options: { endpoints: { rpc: string }; platform: { fetch?: typeof fetch } }) => ({
    settings: { assetPinning: 'pinned', endpoints: { rpc: options.endpoints.rpc } },
    platform: { fetch: options.platform.fetch ?? fetch },
    options,
  }),
  openNimbusSession: async (
    loaded: Session['sdk'],
    { connectedWallet }: { connectedWallet: Session['wallet'] & { account: { address: string } } },
    { gatewayToken, signatureSecretStore }: { gatewayToken: string; signatureSecretStore: { readSignatureSecret: () => Promise<{ signatureSecret: { reveal(): Uint8Array } }> } },
  ) => {
    sdk.secrets.push((await signatureSecretStore.readSignatureSecret()).signatureSecret.reveal())
    const session = { sdk: loaded, wallet: connectedWallet, walletAddress: connectedWallet.account.address, platformWallet: sdk.platformWallet, gatewayToken }
    sdk.sessions.push(session)
    return { kind: 'opened', session }
  },
  readRegistration: async () => ({ kind: sdk.registered ? 'registered' : 'unregistered', poolIndex: 0 }),
  createRegistrationContext: async (session: Session) => ({ session }),
  createDepositContext: async (session: Session) => ({ session }),
  createWithdrawalContext: async (session: Session) => ({ session }),
  register: sdk.register,
  deposit: sdk.deposit,
  withdraw: sdk.withdraw,
  syncNoteStore: async () => ({ kind: 'ingested' }),
  readBalances: async (session: Session) => {
    sdk.reads.push(session.sdk.settings.endpoints.rpc)
    return sdk.balances
  },
  fetchRelayMinimumAmounts: async () => [{ mint: USDC, deposit: 0n, withdrawal: 0n }],
  isNimbusSolanaFlowError: (error: unknown) => error instanceof sdk.FlowError,
}))

const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const POOL = address('nimBUs55CbjkNfy8UvK48DqFTY7L2mdkmZMQC9mk6LK')
const USER_REGISTRY = address('user69YjhU8d8noiQy9H3zsPnSiT38DK8qZfmrWSLjL')
const TOKEN_PROGRAM = address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')
const ATA_PROGRAM = address('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')
const SYSTEM_PROGRAM = address('11111111111111111111111111111111')
const PROCESS = [24, 0, 0]
const REGISTER = [0, 0, 0]
const FEE_POLICY = '4JXa6asEd1JeV8VND5BooKNz2j4zXJJVjLtRGhCLiJ4X'
const ORIGIN = 'https://nameless.trade'
const TOKEN = 'gateway-token'
const UNIT = 1_000_000n
const LAST_VALID = 1_234
const key = () => Keypair.generate().publicKey.toBase58() as Address
const BLOCKHASH = key() as unknown as Blockhash
const deny = () => new sdk.FlowError('committee-mismatched', 'the screener did not clear the transaction: final, deny')

describe('nimbus adapter', () => {
  let mainKey: KeyPairSigner
  let mainUsdc: Address
  let platformUsdc: Address
  const alias = key()
  const platform = key()
  let messages: Uint8Array[]
  let walletSigned: Uint8Array[]
  let noted: Signed[]
  let bps: { deposit: bigint; withdraw: bigint }
  const onSigned = async (s: Signed) => void noted.push(s)
  const signWire = async (wire: Uint8Array) => {
    walletSigned.push(wire)
    const signed = await partiallySignTransaction([mainKey.keyPair], getTransactionDecoder().decode(wire) as never)
    return new Uint8Array(getTransactionEncoder().encode(signed))
  }
  const owner: RailOwner = {
    get address() {
      return mainKey.address
    },
    signMessage: async (message) => {
      messages.push(message)
      return signBytes(mainKey.keyPair.privateKey, message)
    },
    signTransaction: async () => {
      throw new Error('Nimbus never signs through web3.js')
    },
    signWireTransaction: (wire) => signWire(wire),
  }
  const v0Wallet = (): RailOwner => ({ address: owner.address, signMessage: owner.signMessage, signTransaction: owner.signTransaction })
  const rpc = (rpcEndpoint: string) => ({
    rpcEndpoint,
    getAccountInfo: async (account: PublicKey) => {
      if (account.toBase58() !== FEE_POLICY) return null
      const data = Buffer.alloc(85)
      data.writeBigUInt64LE(bps.deposit, 37)
      data.writeBigUInt64LE(bps.withdraw, 53)
      return { owner: new PublicKey(POOL), data }
    },
  })
  const ownerRpc = rpc('https://owner.example/')
  const recipientRpc = rpc('https://recipient.example/')
  const options = (overrides = {}) => ({
    connections: { owner: ownerRpc as unknown as Connection, recipient: recipientRpc as unknown as Connection },
    keyBasePath: '',
    keepOut: [alias],
    origin: ORIGIN,
    plan: 'p1',
    token: 'USDC' as const,
    ...overrides,
  })
  const adapter = nimbus({ gatewayToken: TOKEN, assetsBaseUrl: '/nimbus/' })
  const open = (plan = 'p1') => adapter.open(owner, options({ plan }))
  const ownerSession = () => sdk.sessions.find((s) => s.sdk.settings.endpoints.rpc === ownerRpc.rpcEndpoint)!

  type Ix = { program?: Address; data?: number[]; accounts?: Address[]; touches?: Address[]; signers?: Address[] }
  type TxOptions = { version?: 0 | 1; payer?: Address; priorityFee?: bigint }
  const nimbusTx = (blockhash: Blockhash, instructions: Ix[], { version = 1, payer = mainKey.address, priorityFee }: TxOptions = {}) =>
    new Uint8Array(
      getTransactionEncoder().encode(
        compileTransaction(
          pipe(
            createTransactionMessage({ version: version as 1 }),
            (m) => setTransactionMessageFeePayer(payer, m),
            (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash, lastValidBlockHeight: 0n }, m),
            (m) => (priorityFee === undefined ? m : setTransactionMessageConfig({ priorityFeeLamports: priorityFee }, m)),
            (m) =>
              appendTransactionMessageInstructions(
                instructions.map(({ program = POOL, data = PROCESS, accounts = [mainKey.address], touches = [], signers = [platform] }) => ({
                  programAddress: program,
                  accounts: [
                    ...accounts.map((account) => ({ address: account, role: AccountRole.READONLY })),
                    ...signers.map((signer) => ({ address: signer, role: AccountRole.READONLY_SIGNER })),
                    ...touches.map((touched) => ({ address: touched, role: AccountRole.WRITABLE })),
                  ],
                  data: new Uint8Array(data),
                })),
                m,
              ),
          ),
        ),
      ),
    )
  const createUsdcAccount = (account = platformUsdc, wallet = platform): Ix => ({
    program: ATA_PROGRAM,
    data: [1],
    accounts: [mainKey.address, account, wallet, address(USDC), SYSTEM_PROGRAM, TOKEN_PROGRAM],
    signers: [],
  })
  const transfer = (amount: bigint, { from = mainUsdc, to = platformUsdc, mint = address(USDC) as Address, tag = 12 } = {}): Ix => {
    const data = new Uint8Array(10)
    new DataView(data.buffer).setBigUint64(1, amount, true)
    data[0] = tag
    data[9] = 6
    return { program: TOKEN_PROGRAM, data: [...data], accounts: [from, mint, to, mainKey.address], signers: [] }
  }
  const funding = () => [createUsdcAccount(), transfer(10n * UNIT)]
  const depositTx = (blockhash: Blockhash, pool: Ix = {}) => nimbusTx(blockhash, [...funding(), pool])
  const registrationTx = (blockhash: Blockhash) => nimbusTx(blockhash, [{ program: USER_REGISTRY }, { data: REGISTER }])
  const sdkSigns = async ({ session }: Context, build: (blockhash: Blockhash) => Uint8Array = (b) => depositTx(b)) => {
    const response = await session.sdk.platform.fetch(session.sdk.settings.endpoints.rpc, {
      method: 'POST',
      body: JSON.stringify({ jsonrpc: '2.0', method: 'getLatestBlockhash' }),
    })
    const { blockhash } = (await response.json()).result.value
    const [out] = await session.wallet.signTransaction({ account: session.wallet.account, transaction: build(blockhash), chain: 'solana:mainnet' } as never)
    return out!.signedTransaction
  }
  const landed = { kind: 'submitted', submission: { submission: { kind: 'landed' } } }
  const sdkDeposits = (build?: (blockhash: Blockhash) => Uint8Array, result: unknown = landed) =>
    sdk.deposit.mockImplementationOnce(async (ctx: Context) => {
      const signed = await sdkSigns(ctx, build)
      sdk.sent.push(getBase58Decoder().decode(Object.values(getTransactionDecoder().decode(signed).signatures)[0]!))
      return result
    })

  beforeAll(async () => {
    mainKey = await createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(32).fill(5))
    mainUsdc = (await walletLinks(mainKey.address))[1]!
    platformUsdc = (await walletLinks(platform))[1]!
  })

  beforeEach(() => {
    messages = []
    walletSigned = []
    noted = []
    bps = { deposit: 0n, withdraw: 10n }
    sdk.secrets = []
    sdk.sessions = []
    sdk.registered = true
    sdk.platformWallet = platform
    sdk.balances = [{ mint: USDC, state: 'available', total: 1_000n * UNIT }]
    sdk.reads = []
    sdk.sent = []
    sdk.register.mockReset()
    sdk.register.mockImplementation(async (ctx: Context) => {
      await sdkSigns(ctx, registrationTx)
      sdk.registered = true
      return landed
    })
    sdk.deposit.mockReset()
    sdk.withdraw.mockReset()
    sdk.withdraw.mockImplementation(async (_ctx: Context, { amount }: { amount: bigint }, { onProgress }: { onProgress: (e: unknown) => void }) => {
      onProgress({ stage: 'prepared', amounts: { payeeAmount: payee(amount, bps.withdraw) } })
      onProgress({ stage: 'proved' })
      onProgress({ stage: 'relayed' })
      return { kind: 'relayed', settlement: { kind: 'landed', signature: new Uint8Array(64).fill(7) } }
    })
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ result: { value: { blockhash: BLOCKHASH, lastValidBlockHeight: LAST_VALID } } })))
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it("keys every plan of a wallet from one signature bound to our origin, never Nimbus's own unlock message", async () => {
    await open('plan-a')
    await open('plan-b')
    const expected = noteKeyMessage(ORIGIN, mainKey.address, 'nimbus')
    expect(messages).toHaveLength(4)
    for (const message of messages) expect(message).toEqual(expected)
    const secret = new Uint8Array(await crypto.subtle.digest('SHA-512', new Uint8Array(await signBytes(mainKey.keyPair.privateKey, expected))))
    expect(sdk.secrets).toEqual([secret, secret, secret, secret])
    await expect(sdk.sessions[0]!.wallet.signMessage()).rejects.toThrow('unlock message')
    expect(sdk.sessions.map((s) => [s.sdk.settings.endpoints.rpc, s.gatewayToken, s.sdk.options.proving, s.sdk.options.assetsBaseUrl])).toEqual(
      [ownerRpc.rpcEndpoint, recipientRpc.rpcEndpoint, ownerRpc.rpcEndpoint, recipientRpc.rpcEndpoint].map((endpoint) => [endpoint, TOKEN, { threading: 'workers' }, '/nimbus/']),
    )
  })

  it.each([
    ['a build without a gateway token', nimbus({ gatewayToken: undefined, assetsBaseUrl: '/nimbus/' }), {}, false, 'built without'],
    ['one RPC provider for both sides', adapter, { connections: { owner: ownerRpc, recipient: rpc(`${ownerRpc.rpcEndpoint}?api-key=other`) } }, false, 'different RPC providers'],
    ['two hosts of one RPC provider', adapter, { connections: { owner: ownerRpc, recipient: rpc('https://staked.owner.example/') } }, false, 'different RPC providers'],
    ['nothing to keep out', adapter, { keepOut: [] }, false, 'keepOut is empty'],
    ['a SOL plan', adapter, { token: 'SOL' }, false, 'USDC only'],
    ['a wallet that cannot sign version 1 transactions', adapter, {}, true, "can't sign the version 1"],
  ])('refuses %s before asking the owner to sign anything', async (_, rail, overrides, v0Only, error) => {
    await expect(rail.open(v0Only ? v0Wallet() : owner, options(overrides) as Parameters<typeof adapter.open>[1])).rejects.toThrow(error)
    expect(messages).toHaveLength(0)
    expect(sdk.sessions).toHaveLength(0)
  })

  describe('deposit', () => {
    beforeEach(() => {
      sdk.balances = []
    })

    it('registers an unregistered wallet first, then signs one deposit on the owner RPC and records it before it is sent', async () => {
      sdk.registered = false
      const order: string[] = []
      sdk.register.mockImplementationOnce(async (ctx: Context) => {
        await sdkSigns(ctx, registrationTx)
        order.push('registered')
        sdk.registered = true
        return landed
      })
      sdkDeposits()
      const session = await open()
      const recorded = async (s: Signed) => void order.push(`noted ${s.lastValidBlockHeight} after ${sdk.sent.length} sent`)
      const tx = await session.deposit(10n * UNIT, recorded)
      expect(order).toEqual(['registered', `noted ${LAST_VALID} after 0 sent`])
      expect(sdk.sent).toEqual([tx])
      expect(walletSigned).toHaveLength(2)
      const [ctx, args] = sdk.deposit.mock.calls[0]!
      expect(ctx.session).toBe(ownerSession())
      expect(args).toEqual({ mint: USDC, amount: 10n * UNIT, recipient: mainKey.address })
      expect(sdk.register.mock.calls[0]![0].session).toBe(ownerSession())
    })

    it('does not register again a wallet Nimbus already knows', async () => {
      sdkDeposits()
      await (await open()).deposit(10n * UNIT, onSigned)
      expect(sdk.register).not.toHaveBeenCalled()
    })

    it('refuses, with nothing signed, a wallet already registered with Nimbus under another key', async () => {
      sdk.registered = false
      sdk.register.mockRejectedValueOnce(new sdk.FlowError('binding-mismatched', 'the user registry binds the connected wallet to another platform wallet'))
      const thrown = await (await open()).deposit(10n * UNIT, onSigned).catch((e) => e)
      expect(thrown).toMatchObject({ outcome: 'refused', message: expect.stringContaining('already registered with Nimbus') })
      expect(walletSigned).toHaveLength(0)
      expect(sdk.deposit).not.toHaveBeenCalled()
    })

    it('does not deposit when the registration did not land', async () => {
      sdk.registered = false
      sdk.register.mockResolvedValueOnce({ kind: 'submitted', submission: { submission: { kind: 'expired' } } })
      await expect((await open()).deposit(10n * UNIT, onSigned)).rejects.toMatchObject({ outcome: 'failed' })
      expect(sdk.deposit).not.toHaveBeenCalled()
    })

    it('refuses before anything is signed when Nimbus charges a deposit fee the plan does not account for', async () => {
      bps.deposit = 5n
      sdkDeposits()
      await expect((await open()).deposit(10n * UNIT, onSigned)).rejects.toMatchObject({ outcome: 'failed' })
      expect(walletSigned).toHaveLength(0)
    })

    const refusedUnsigned = async (build: (blockhash: Blockhash) => Uint8Array, message: string) => {
      sdkDeposits(build)
      await expect((await open()).deposit(10n * UNIT, onSigned)).rejects.toMatchObject({ outcome: 'failed', message: expect.stringContaining(message) })
      expect(walletSigned).toHaveLength(0)
      expect(noted).toEqual([])
      expect(sdk.sent).toEqual([])
    }

    it('never lets the owner sign a deposit that touches the alias', async () => {
      await refusedUnsigned((b) => depositTx(b, { touches: [alias] }), alias)
    })

    it("never lets the owner sign a deposit that touches the alias's USDC account", async () => {
      const [, aliasUsdc] = await walletLinks(alias)
      await refusedUnsigned((b) => depositTx(b, { touches: [aliasUsdc!] }), aliasUsdc!)
    })

    it('never lets the owner sign a deposit whose platform wallet is an account kept out', async () => {
      sdk.platformWallet = alias
      await refusedUnsigned((b) => depositTx(b, { signers: [alias] }), alias)
    })

    it('refuses a deposit that does not call the Nimbus pool', async () => {
      await refusedUnsigned((b) => nimbusTx(b, [createUsdcAccount(), { ...transfer(10n * UNIT), signers: [platform] }]), 'Nimbus pool')
    })

    it('refuses a deposit that also calls a program Nimbus deposits never need', async () => {
      await refusedUnsigned((b) => nimbusTx(b, [...funding(), { program: SYSTEM_PROGRAM, signers: [] }, {}]), SYSTEM_PROGRAM)
    })

    it.each([
      ["from a token account other than the owner's USDC account", () => [createUsdcAccount(), transfer(10n * UNIT, { from: key() })]],
      ["into an account other than the platform wallet's USDC account", () => [createUsdcAccount(), transfer(10n * UNIT, { to: key() })]],
      ['of another mint', () => [createUsdcAccount(), transfer(10n * UNIT, { mint: key() })]],
      ['beyond the deposit', () => [createUsdcAccount(), transfer(10n * UNIT + 1n)]],
      ['in two transfers that add up to more than the deposit', () => [createUsdcAccount(), transfer(10n * UNIT), transfer(10n * UNIT)]],
      ['through another token instruction (Approve)', () => [createUsdcAccount(), transfer(10n * UNIT, { tag: 4 })]],
      ["after creating a token account other than the platform wallet's USDC account", () => [createUsdcAccount(mainUsdc, mainKey.address), transfer(10n * UNIT)]],
    ])("refuses a deposit that moves the owner's USDC %s", async (_, funding) => {
      await refusedUnsigned((b) => nimbusTx(b, [...funding(), {}]), "platform wallet's USDC account")
    })

    it("signs a deposit that only tops up what the platform wallet's existing USDC account lacks", async () => {
      sdkDeposits((b) => nimbusTx(b, [transfer(4n * UNIT), {}]))
      const tx = await (await open()).deposit(10n * UNIT, onSigned)
      expect(sdk.sent).toEqual([tx])
    })

    it('refuses a deposit that pays a priority fee, which the SOL kept for it does not cover', async () => {
      await refusedUnsigned((b) => nimbusTx(b, [...funding(), {}], { priorityFee: 5_000n }), 'priority fee')
    })

    it.each([
      ['a third signer', [platform, key()]],
      ['no platform wallet', []],
      ['another platform wallet', [key()]],
    ])('refuses a deposit signed by %s', async (_, signers) => {
      await refusedUnsigned((b) => depositTx(b, { signers: signers as Address[] }), 'platform wallet only')
    })

    it('refuses a deposit someone else pays for', async () => {
      await refusedUnsigned((b) => nimbusTx(b, [...funding(), {}], { payer: platform }), 'pay for its own')
    })

    it('refuses a version 0 deposit, which could load accounts through a lookup table', async () => {
      await refusedUnsigned((b) => nimbusTx(b, [...funding(), {}], { version: 0 }), 'version 1')
    })

    it('refuses a registration handed over as the deposit, so the platform wallet co-signs only the step being run', async () => {
      await refusedUnsigned(registrationTx, USER_REGISTRY)
      await refusedUnsigned((b) => nimbusTx(b, [...funding(), { data: REGISTER }]), "pool's deposit instruction")
    })

    it('refuses a deposit handed over as the registration', async () => {
      sdk.registered = false
      sdk.register.mockImplementationOnce(async (ctx: Context) => sdkSigns(ctx, depositTx))
      await expect((await open()).deposit(10n * UNIT, onSigned)).rejects.toMatchObject({ outcome: 'failed', message: expect.stringContaining('Nimbus registration calls') })
      expect(walletSigned).toHaveLength(0)
      expect(sdk.deposit).not.toHaveBeenCalled()
    })

    it('refuses a deposit built on a blockhash the adapter did not fetch, so its expiry is known', async () => {
      await refusedUnsigned(() => depositTx(key() as unknown as Blockhash), 'blockhash')
    })

    it('refuses a deposit the wallet changed while signing', async () => {
      sdkDeposits()
      const changed = vi.spyOn(owner, 'signWireTransaction').mockImplementationOnce(async () => signWire(depositTx(BLOCKHASH, { touches: [key()] })))
      await expect((await open()).deposit(10n * UNIT, onSigned)).rejects.toMatchObject({ outcome: 'failed', message: expect.stringContaining('changed') })
      expect(noted).toEqual([])
      expect(sdk.sent).toEqual([])
      changed.mockRestore()
    })

    it('does not send a deposit whose signature could not be recorded', async () => {
      sdkDeposits()
      const failing = async () => {
        throw new Error('QuotaExceededError')
      }
      await expect((await open()).deposit(10n * UNIT, failing)).rejects.toMatchObject({ outcome: 'failed', message: 'QuotaExceededError' })
      expect(sdk.sent).toEqual([])
    })

    it('signs at most one deposit transaction and reports a second request as unknown with the first', async () => {
      sdk.deposit.mockImplementationOnce(async (ctx: Context) => {
        await sdkSigns(ctx)
        await sdkSigns(ctx)
        return landed
      })
      const thrown = await (await open()).deposit(10n * UNIT, onSigned).catch((e) => e)
      expect(thrown).toMatchObject({ outcome: 'unknown', tx: noted[0]!.signature })
      expect(walletSigned).toHaveLength(1)
    })

    it.each([
      ['failed on chain', 'failed', 'failed'],
      ['expired', 'expired', 'failed'],
      ['not settled yet', 'unknown', 'unknown'],
    ])('maps a deposit that %s, with its tx', async (_, kind, outcome) => {
      sdkDeposits(undefined, { kind: 'submitted', submission: { submission: { kind } } })
      const thrown = await (await open()).deposit(10n * UNIT, onSigned).catch((e) => e)
      expect(thrown).toMatchObject({ outcome, tx: noted[0]!.signature })
    })

    it('treats a throw after the owner signed as unknown, with the signed tx', async () => {
      sdk.deposit.mockImplementationOnce(async (ctx: Context) => {
        await sdkSigns(ctx)
        throw new Error('confirmation timed out')
      })
      const thrown = await (await open()).deposit(10n * UNIT, onSigned).catch((e) => e)
      expect(thrown).toMatchObject({ outcome: 'unknown', tx: noted[0]!.signature })
    })

    it.each([
      ['a screening denial', deny(), 'refused'],
      ['an unreachable service', new Error('service-unavailable'), 'failed'],
    ])('maps %s before anything was signed', async (_, error, outcome) => {
      sdk.deposit.mockRejectedValueOnce(error)
      const thrown = await (await open()).deposit(10n * UNIT, onSigned).catch((e) => e)
      expect(thrown).toBeInstanceOf(RailError)
      expect(thrown.outcome).toBe(outcome)
      expect(walletSigned).toHaveLength(0)
    })
  })

  it('lands every planned chunk exactly under the default withdrawal rate, from the recipient session, with fees out of the gross', async () => {
    const session = await open()
    for (const level of ['fast', 'balanced', 'max'] as const) {
      for (const { amount } of planFunding(10_000n * UNIT, level, await session.terms())) {
        await expect(session.withdrawTo(alias, amount)).resolves.toBe(getBase58Decoder().decode(new Uint8Array(64).fill(7)))
        const [ctx, args, opts] = sdk.withdraw.mock.calls.at(-1)!
        expect(payee(args.amount, 10n)).toBe(amount)
        expect(ctx.session.sdk.settings.endpoints.rpc).toBe(recipientRpc.rpcEndpoint)
        expect(args).toMatchObject({ mint: USDC, recipient: alias })
        expect(opts.fees).toBe('deducted')
      }
    }
  })

  it('grosses up with the rate read at send time, not the one planned with', async () => {
    const session = await open()
    const [chunk] = planFunding(1_000n * UNIT, 'fast', await session.terms())
    bps.withdraw = 20n
    await session.withdrawTo(alias, chunk!.amount)
    expect(payee(sdk.withdraw.mock.calls[0]![1].amount, 20n)).toBe(chunk!.amount)
  })

  it("refuses a fee policy account whose layout it doesn't know", async () => {
    const session = await open()
    vi.spyOn(recipientRpc, 'getAccountInfo').mockResolvedValueOnce({ owner: new PublicKey(POOL), data: Buffer.alloc(86) })
    await expect(session.terms()).rejects.toMatchObject({ outcome: 'failed' })
  })

  it('refuses to withdraw to the depositing wallet or its USDC account', async () => {
    const session = await open()
    for (const to of await walletLinks(mainKey.address)) {
      await expect(session.withdrawTo(to, 2n * UNIT)).rejects.toMatchObject({ outcome: 'failed' })
    }
    expect(sdk.withdraw).not.toHaveBeenCalled()
  })

  it('counts only available USDC, read on the recipient session', async () => {
    sdk.balances = [
      { mint: USDC, state: 'available', total: 5n * UNIT },
      { mint: USDC, state: 'pending', total: 7n * UNIT },
      { mint: USDC, state: 'reserved', total: 9n * UNIT },
      { mint: key(), state: 'available', total: 11n * UNIT },
    ]
    expect(await (await open()).balance()).toBe(5n * UNIT)
    expect(sdk.reads).toEqual([recipientRpc.rpcEndpoint])
  })

  describe('withdrawal outcomes', () => {
    const outcomeOf = async (implementation: (onProgress: (e: unknown) => void) => Promise<unknown>) => {
      sdk.withdraw.mockImplementationOnce(async (_ctx: Context, _args: unknown, { onProgress }: { onProgress: (e: unknown) => void }) => implementation(onProgress))
      return (await open()).withdrawTo(alias, 10n * UNIT).catch((e) => e)
    }
    const prepared = (onProgress: (e: unknown) => void, payeeAmount = 10n * UNIT) => onProgress({ stage: 'prepared', amounts: { payeeAmount } })

    it.each([
      ['a relay still pending', { kind: 'relayed', settlement: { kind: 'pending', state: 'sent' } }, 'unknown'],
      ['a relay the relayer gave up', { kind: 'relayed', settlement: { kind: 'failed', state: 'expired', failureCode: '' } }, 'failed'],
      ['a relayer refusal', { kind: 'relay-refused', code: 'FEE_REQUIRED', detail: 'tip' }, 'failed'],
      ['too little balance', { kind: 'refused', refusal: { kind: 'insufficient', available: 1n } }, 'failed'],
      ['a merge that did not settle', { kind: 'merge-failed', mergesCompleted: 1, cause: { kind: 'timeout' } }, 'failed'],
    ])('maps %s', async (_, result, outcome) => {
      expect(await outcomeOf(async (onProgress) => (prepared(onProgress), result))).toMatchObject({ outcome })
    })

    it('flags a withdrawal that paid other than the planned amount as unknown, with its tx', async () => {
      const thrown = await outcomeOf(async (onProgress) => {
        prepared(onProgress, 10n * UNIT + 4n)
        return { kind: 'relayed', settlement: { kind: 'landed', signature: new Uint8Array(64).fill(3) } }
      })
      expect(thrown).toMatchObject({ outcome: 'unknown', tx: getBase58Decoder().decode(new Uint8Array(64).fill(3)) })
    })

    it.each([
      ['a throw before proving', 'prepared', new Error('service-unavailable'), 'failed'],
      ['a screening denial after proving', 'proved', deny(), 'refused'],
      ['an inconclusive screening after proving', 'proved', new sdk.FlowError('committee-mismatched', 'the screener did not clear the transaction: final, indeterminate'), 'failed'],
      ['a throw after proving, when the relay may have been posted', 'proved', new Error('fetch failed'), 'unknown'],
      ['a throw after the relayer admitted it', 'relayed', new Error('fetch failed'), 'unknown'],
    ])('maps %s', async (_, stage, error, outcome) => {
      const thrown = await outcomeOf(async (onProgress) => {
        prepared(onProgress)
        onProgress({ stage })
        throw error
      })
      expect(thrown).toMatchObject({ outcome })
    })
  })

  it('runs one balance read or withdrawal at a time per session', async () => {
    let inFlight = 0
    let most = 0
    sdk.withdraw.mockImplementation(async (_ctx: Context, { amount }: { amount: bigint }, { onProgress }: { onProgress: (e: unknown) => void }) => {
      most = Math.max(most, ++inFlight)
      onProgress({ stage: 'prepared', amounts: { payeeAmount: payee(amount, 10n) } })
      await new Promise((resolve) => setTimeout(resolve, 5))
      inFlight--
      return { kind: 'relayed', settlement: { kind: 'landed', signature: new Uint8Array(64).fill(7) } }
    })
    const session = await open()
    await Promise.all([session.withdrawTo(alias, 10n * UNIT), session.withdrawTo(alias, 20n * UNIT), session.balance()])
    expect(most).toBe(1)
  })
})

function payee(gross: bigint, bps: bigint): bigint {
  let low = 0n
  let high = gross
  while (low < high) {
    const mid = (low + high + 1n) / 2n
    if (mid + (mid * bps + 9_999n) / 10_000n <= gross) low = mid
    else high = mid - 1n
  }
  return low
}
