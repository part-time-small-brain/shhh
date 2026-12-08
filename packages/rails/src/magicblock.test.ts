import { grossFor, walletLinks } from '@shhh/core'
import { type Address, getBase58Decoder } from '@solana/kit'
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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAGICBLOCK_LEVELS, magicBlock, planMagicBlock } from './magicblock.ts'
import { RailError, type RailOwner, type Route, type Signed } from './rail.ts'

const API = 'https://payments.magicblock.app/v1/spl/transfer'
const PROGRAM = new PublicKey('SPLxh1LVZzEkX99H6rqYizhytLWPZVV296zyYDPagv2')
const DELEGATION = new PublicKey('DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh')
const MEMO = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr')
const TABLE = new PublicKey('54M1BrqVSg1UGTmhH44gQPsPVyuMpmcVBkaY2wYNSVZB')
const VAULT = 'EgUQeWLDL8QyduApWvAPZcEitcNKQKdnNuvLm16Db8Dy'
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const USDC = 1_000_000n
const SIGNATURE = new Uint8Array(64).fill(9)
const SIGNED = getBase58Decoder().decode(SIGNATURE)
const OUR_BLOCKHASH = { blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 455_730_400 }
const key = () => Keypair.generate().publicKey
const FEE_PAYER = key().toBase58()

const MAIN_REAL = '7NEunwcFff5k4BrgiqSZge56Xqb3yB9CYsXgUpsPW1kg' as Address
const ALIAS_REAL = 'FQLz7wBe1hMDBRCLvckqpf73RhWZphc4sL4zyeUvdtEo' as Address
const BUILT_BY_MAGICBLOCK_FOR_10_USDC_IN_2_PARTS =
  'AQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAQABDV6XC//HXJV1vZr9S0bFBgEBuzmoovkHaRRgCZE8XJ1N+0vs21STZxGbmLB7RRngrA05CvR/4DAoUurOK0L7ZYIa0HF96B0GAo3g4GnIsSAywUY5SbHWSxySwb60kuuJGI7DOHTi/wptWEPvPLIqMV7AStmWtC95BL1Np1djnoXpb2OZoyq/2qwDiiStsC7/m6H4IouIMPQZDNWQfKxdjR5nvr5TNjseb6F5YiZuSkVbEUQBuNWNsPm8sIl95WB4hmVxgK3VsquwdPDbu5TB/x+yHV8zqSMOKHfQliFFBYeRT+TvoODC5mQo8Y+OtBzjX4pH6XSbMXszvSj/jX1Vo7+toNbOlI37p4Iz4BW7wIDbxuknxrzYBPwOjRtzeY4reQ6uCgAjMD1rhAxcaKH15zh4BIrcFaRxiolaBk9EI3mOdBoOrnr6KMy+7u79pGy9RvZ2egWqRRzp0HM27hb7SFf42Tpb9gUzLvabKVqGmvSWp99JMC4A8IOhFU6fII08gAaAyOpzyqzhHfDBuMDlL60R6ixsAMKAfeDvBuWHx19HkhUesgEY0QipFDMr/bIcUrpXzRyveQV0OnzLl6QNPqsDDAUBAAAQEQEADAgAAQwCAwQSESEEBT1HGoWecy5oC8lY+EEHK48/vBlzm+aXxMaBEm+MH3QMEwANBQYHAAwICQoSExEQFBULDg/EARkY8XYogJaYAAAAAAABSzF+/M+GtvEAQof8xHpc42e1a/Xo8M+rUdtlGV7cVxsGKABA2dSjQxiSCyK0mEuJrSKENunJ1CfE9BQB5y+3AhybLG7gU+RV8cfz/IGByt4BBT1HGoWecy5oC8lY+EEHK48/vBlzm+aXxMaBEm+MH3REdtLrnbWbbp1764WZ4NzsFY9CfWUya/VJU6g1XpjQ1G0XBqZ0BTEwIvQiTyb8x2N4LLRCZGCY73B0VVQbB1Vf+Wv/HzYBPEobnF4DlPrillkBJes+dejUGsur4dCFm+95nPU6xtIDACVqBiMGAgQFJA=='

type Rpc = { method: string; params: unknown[] }
type Payout = { signature: string; slot: number; to: string; amount: bigint; source?: string; vaultOut?: bigint; err?: boolean }

describe('magicblock adapter', () => {
  let main: Address
  let alias: Address
  let signed: VersionedTransaction[]
  let sent: Uint8Array[]
  let noted: string[]
  let requests: Record<string, unknown>[]
  let api: { status: number; body: () => string }
  let tables: Record<string, PublicKey[]>
  let confirmed: { value: { err: unknown } } | Error
  let payouts: Payout[]
  let reads: Rpc[]
  const onSigned = async ({ signature, lastValidBlockHeight }: Signed) => void noted.push(`${signature} ${lastValidBlockHeight} after ${sent.length} sent`)
  const owner = (): RailOwner => ({
    address: main,
    signMessage: async () => {
      throw new Error('MagicBlock never asks the owner to sign a message')
    },
    signTransaction: async (tx) => {
      signed.push(tx)
      tx.signatures[0] = SIGNATURE
      return tx
    },
  })
  const ownerRpc = {
    rpcEndpoint: 'https://owner.example',
    getLatestBlockhash: async () => OUR_BLOCKHASH,
    getAddressLookupTable: async (k: PublicKey) => {
      const addresses = tables[k.toBase58()]
      return { value: addresses ? new AddressLookupTableAccount({ key: k, state: lookupState(addresses) }) : null }
    },
    sendRawTransaction: async (bytes: Uint8Array) => {
      sent.push(bytes)
      return SIGNED
    },
    confirmTransaction: async () => {
      if (confirmed instanceof Error) throw confirmed
      return confirmed
    },
    getSignatureStatuses: async ([signature]: string[]) => ({ value: [signature === SIGNED ? { slot: 100 } : null] }),
  }
  const recipientRpc = { rpcEndpoint: 'https://recipient.example' }
  const options = (overrides = {}) => ({
    connections: { owner: ownerRpc as unknown as Connection, recipient: recipientRpc as unknown as Connection },
    keyBasePath: '',
    keepOut: [alias],
    origin: 'https://app.shhh.markets',
    plan: 'p1',
    token: 'USDC' as const,
    ...overrides,
  })
  const open = (overrides = {}) => magicBlock.open(owner(), options(overrides))
  const route = (level: keyof typeof MAGICBLOCK_LEVELS = 'fast', amount = 10n * USDC): Route => ({ to: alias, chunks: [{ amount, atMs: MAGICBLOCK_LEVELS[level].maxDelayMs }] })
  const deposit = async (r = route(), amount?: bigint) => {
    const session = await open()
    return session.deposit(amount ?? grossFor(r.chunks[0]!.amount, (await session.terms()).fee), onSigned, r)
  }
  const refusedUnsigned = async (attempt: Promise<string>, message: string) => {
    await expect(attempt).rejects.toMatchObject({ outcome: 'failed', message: expect.stringContaining(message) })
    expect(signed).toHaveLength(0)
    expect(noted).toEqual([])
    expect(sent).toEqual([])
  }
  const transfer = ({ loaded = [key()], table = TABLE, amount = 10n * USDC, exactOut = 1, payer = new PublicKey(main), signers = [] as PublicKey[], extra = [] as TransactionInstruction[], destination }: {
    loaded?: PublicKey[]
    table?: PublicKey
    amount?: bigint
    exactOut?: number
    payer?: PublicKey
    signers?: PublicKey[]
    extra?: TransactionInstruction[]
    destination?: PublicKey
  } = {}) => {
    const data = new Uint8Array(128)
    crypto.getRandomValues(data)
    data[0] = 25
    new DataView(data.buffer).setBigUint64(5, amount, true)
    data[13] = exactOut
    if (destination) data.set(destination.toBytes(), 14)
    const instruction = new TransactionInstruction({
      programId: PROGRAM,
      keys: [{ pubkey: payer, isSigner: true, isWritable: true }, ...signers.map((pubkey) => ({ pubkey, isSigner: true, isWritable: false })), ...loaded.map((pubkey) => ({ pubkey, isSigner: false, isWritable: true }))],
      data: Buffer.from(data),
    })
    tables[table.toBase58()] = [key(), ...loaded]
    const message = new TransactionMessage({ payerKey: payer, recentBlockhash: key().toBase58(), instructions: [instruction, ...extra] })
    const tx = new VersionedTransaction(message.compileToV0Message([new AddressLookupTableAccount({ key: table, state: lookupState(tables[table.toBase58()]!) })]))
    return Buffer.from(tx.serialize()).toString('base64')
  }
  const answers = (base64: string) => (api.body = () => JSON.stringify({ kind: 'transfer', version: 'v0', transactionBase64: base64, sendTo: 'base', requiredSigners: [main] }))

  beforeEach(() => {
    main = key().toBase58() as Address
    alias = key().toBase58() as Address
    signed = []
    sent = []
    noted = []
    requests = []
    tables = {}
    confirmed = { value: { err: null } }
    payouts = []
    reads = []
    api = { status: 200, body: () => '' }
    answers(transfer())
    vi.stubGlobal('fetch', async (url: string, init: { body: string }) => {
      if (url === API) {
        requests.push(JSON.parse(init.body))
        return new Response(api.body(), { status: api.status })
      }
      if (url.startsWith(recipientRpc.rpcEndpoint)) {
        const { id, method, params } = JSON.parse(init.body) as Rpc & { id: number }
        reads.push({ method, params })
        return new Response(JSON.stringify({ jsonrpc: '2.0', id, result: await answer(method, params) }))
      }
      throw new Error(`unexpected fetch ${url}`)
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  async function answer(method: string, params: unknown[]) {
    if (method === 'getSignaturesForAddress') {
      const [account, { limit, before }] = params as [string, { limit: number; before?: string }]
      const mine = await Promise.all(payouts.map(async (payout) => ((await walletLinks(payout.to as Address))[1] === account ? payout : undefined)))
      const listed = mine.filter((payout): payout is Payout => payout !== undefined).sort((a, b) => b.slot - a.slot)
      const from = before ? listed.findIndex((payout) => payout.signature === before) + 1 : 0
      return listed.slice(from, from + limit).map(({ signature, slot, err }) => ({ signature, slot, err: err ? { InstructionError: [0, 'Custom'] } : null, blockTime: null, memo: null, confirmationStatus: 'finalized' }))
    }
    if (method === 'getTransaction') {
      const payout = payouts.find(({ signature }) => signature === params[0])!
      const toUsdc = (await walletLinks(payout.to as Address))[1]!
      const keys = [FEE_PAYER, toUsdc, payout.source ?? VAULT, DELEGATION.toBase58(), PROGRAM.toBase58()]
      const balance = (accountIndex: number, owner: string, amount: bigint) => ({ accountIndex, mint: USDC_MINT, owner, uiTokenAmount: { amount: amount.toString(), decimals: 6, uiAmount: null, uiAmountString: '' } })
      const called = { programIdIndex: 4, accounts: [1, 2], data: '' }
      return {
        slot: payout.slot,
        blockTime: null,
        version: 1,
        transaction: { signatures: [payout.signature], message: { header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 2 }, accountKeys: keys, recentBlockhash: key().toBase58(), instructions: [{ programIdIndex: 3, accounts: [0, 1, 2], data: '' }] } },
        meta: {
          err: payout.err ? { InstructionError: [0, 'Custom'] } : null,
          fee: 5000,
          preBalances: [0, 0, 0, 0, 0],
          postBalances: [0, 0, 0, 0, 0],
          innerInstructions: [{ index: 0, instructions: [called] }],
          preTokenBalances: [balance(1, payout.to, 0n), balance(2, 'source', 1_000n * USDC)],
          postTokenBalances: [balance(1, payout.to, payout.amount), balance(2, 'source', 1_000n * USDC - (payout.vaultOut ?? payout.amount))],
          loadedAddresses: { writable: [], readonly: [] },
          logMessages: [],
        },
      }
    }
    throw new Error(`unexpected rpc ${method}`)
  }

  describe('deposit', () => {
    it("signs MagicBlock's real transfer for the alias, on our blockhash, records it before sending it on the owner's RPC, and waits for it to land", async () => {
      main = MAIN_REAL
      alias = ALIAS_REAL
      tables[TABLE.toBase58()] = Array.from({ length: 144 }, key)
      answers(BUILT_BY_MAGICBLOCK_FOR_10_USDC_IN_2_PARTS)
      const real = VersionedTransaction.deserialize(Buffer.from(BUILT_BY_MAGICBLOCK_FOR_10_USDC_IN_2_PARTS, 'base64'))
      expect(Buffer.from(real.message.serialize()).includes(new PublicKey(ALIAS_REAL).toBuffer())).toBe(false)
      expect(await deposit(route('fast', 10n * USDC), 10_010_000n)).toBe(SIGNED)
      expect(noted).toEqual([`${SIGNED} ${OUR_BLOCKHASH.lastValidBlockHeight} after 0 sent`])
      expect(signed[0]!.message.recentBlockhash).toBe(OUR_BLOCKHASH.blockhash)
      expect(VersionedTransaction.deserialize(sent[0]!).message.serialize()).toEqual(signed[0]!.message.serialize())
    })

    it.each(Object.entries(MAGICBLOCK_LEVELS))(
      'asks for a private base-to-base transfer at the %s split and delays, exact out, with no memo, reference, sponsor or platform fee',
      async (level, { split, minDelayMs, maxDelayMs }) => {
        const amount = BigInt(split) * 5n * USDC
        answers(transfer({ amount }))
        await deposit(route(level as keyof typeof MAGICBLOCK_LEVELS, amount))
        expect(requests).toEqual([
          {
            from: main,
            to: alias,
            mint: USDC_MINT,
            amount: Number(amount),
            visibility: 'private',
            fromBalance: 'base',
            toBalance: 'base',
            cluster: 'mainnet-private',
            minDelayMs: String(minDelayMs),
            maxDelayMs: String(maxDelayMs),
            split,
            exactOut: true,
          },
        ])
      },
    )

    it("refuses a transfer that loads the alias, or only the alias's USDC account, through MagicBlock's lookup table", async () => {
      answers(transfer({ loaded: [new PublicKey(alias)] }))
      await refusedUnsigned(deposit(), alias)
      const [, aliasUsdc] = await walletLinks(alias)
      answers(transfer({ loaded: [new PublicKey(aliasUsdc!)] }))
      await refusedUnsigned(deposit(), aliasUsdc!)
    })

    it('refuses a transfer that names the alias in plain bytes, as the ephemeral route does', async () => {
      answers(transfer({ destination: new PublicKey(alias) }))
      await refusedUnsigned(deposit(), alias)
    })

    it("refuses a lookup table other than MagicBlock's, and one the owner's RPC cannot find", async () => {
      answers(transfer({ table: key() }))
      await refusedUnsigned(deposit(), 'not the rail')
      answers(transfer())
      delete tables[TABLE.toBase58()]
      await refusedUnsigned(deposit(), 'not found')
    })

    it('refuses a memo, or any program besides MagicBlock token program', async () => {
      const memo = new TransactionInstruction({ programId: MEMO, keys: [], data: Buffer.from('shhh') })
      answers(transfer({ extra: [memo] }))
      await refusedUnsigned(deposit(), 'program other than')
      answers(transfer({ extra: [SystemProgram.transfer({ fromPubkey: new PublicKey(main), toPubkey: key(), lamports: 1 })] }))
      await refusedUnsigned(deposit(), 'program other than')
    })

    it('takes the set-up MagicBlock sends with a transfer, and refuses anything else its program can do', async () => {
      const also = (...data: number[]) => new TransactionInstruction({ programId: PROGRAM, keys: [], data: Buffer.from(data) })
      answers(transfer({ extra: [also(2, 0, 242, 5, 42, 1, 0, 0, 0)] }))
      await refusedUnsigned(deposit(), 'more than set up and send')
      answers(transfer({ extra: [also(0), also(0)] }))
      await refusedUnsigned(deposit(), 'more than set up and send')
      answers(transfer({ extra: [also(0), also(4)] }))
      await deposit()
      expect(sent).toHaveLength(1)
    })

    it('counts a transfer the wallet refuses as not sent, so it can be tried again at once', async () => {
      const refusing = {
        ...owner(),
        signTransaction: async () => {
          throw { code: 4001 }
        },
      }
      await expect((await magicBlock.open(refusing, options())).deposit(10_010_000n, onSigned, route())).rejects.toMatchObject({ outcome: 'failed' })
    })

    it('refuses a transfer paid by someone else or needing a second signer', async () => {
      answers(transfer({ payer: key() }))
      await refusedUnsigned(deposit(), 'depositing wallet alone')
      answers(transfer({ signers: [key()] }))
      await refusedUnsigned(deposit(), 'depositing wallet alone')
    })

    it('refuses a transfer for another amount or without exact out', async () => {
      answers(transfer({ amount: 10n * USDC + 1n }))
      await refusedUnsigned(deposit(), 'does not send exactly')
      answers(transfer({ exactOut: 0 }))
      await refusedUnsigned(deposit(), 'does not send exactly')
    })

    it.each<[string, Route | undefined, bigint | undefined, string]>([
      ['no route', undefined, undefined, 'needs its destination'],
      ['a level MagicBlock does not offer', { to: '' as Address, chunks: [{ amount: 10n * USDC, atMs: 60_000 }] }, undefined, 'not a MagicBlock plan'],
      ['two arrivals', { to: '' as Address, chunks: [{ amount: 10n * USDC, atMs: MAGICBLOCK_LEVELS.fast.maxDelayMs }, { amount: 10n * USDC, atMs: MAGICBLOCK_LEVELS.fast.maxDelayMs }] }, undefined, 'not a MagicBlock plan'],
      ['parts that are not equal 5 USDC multiples', { to: '' as Address, chunks: [{ amount: 12n * USDC, atMs: MAGICBLOCK_LEVELS.fast.maxDelayMs }] }, undefined, 'not a MagicBlock plan'],
      ['a deposit that is not the arrival plus the fee', { to: '' as Address, chunks: [{ amount: 10n * USDC, atMs: MAGICBLOCK_LEVELS.fast.maxDelayMs }] }, 10_009_999n, 'plus'],
    ])('refuses %s before asking MagicBlock anything', async (_, given, amount, message) => {
      const r = given && { ...given, to: alias }
      await refusedUnsigned((await open()).deposit(amount ?? 10_010_000n, onSigned, r), message)
      expect(requests).toEqual([])
    })

    it('refuses to send to the depositing wallet or its USDC account', async () => {
      for (const to of await walletLinks(main)) {
        await refusedUnsigned((await open()).deposit(10_010_000n, onSigned, { ...route(), to }), 'back to the wallet')
      }
      expect(requests).toEqual([])
    })

    it('refuses a transfer the wallet changed while signing, and never sends it', async () => {
      const changing = {
        ...owner(),
        signTransaction: async (tx: VersionedTransaction) => {
          tx.message.compiledInstructions.push({ programIdIndex: 0, accountKeyIndexes: [], data: new Uint8Array([1]) })
          return tx
        },
      }
      await expect((await magicBlock.open(changing, options())).deposit(10_010_000n, onSigned, route())).rejects.toMatchObject({ outcome: 'failed', message: expect.stringContaining('changed') })
      expect(noted).toEqual([])
      expect(sent).toEqual([])
    })

    it('sends the transfer as the wallet signed it when the wallet only added its own priority fee', async () => {
      const pricing = {
        ...owner(),
        signTransaction: async (tx: VersionedTransaction) => {
          const lookups = await Promise.all(tx.message.addressTableLookups.map(async ({ accountKey }) => (await ownerRpc.getAddressLookupTable(accountKey)).value!))
          const { payerKey, recentBlockhash, instructions } = TransactionMessage.decompile(tx.message, { addressLookupTableAccounts: lookups })
          const priced = [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000 }), ...instructions]
          const edited = new VersionedTransaction(new TransactionMessage({ payerKey, recentBlockhash, instructions: priced }).compileToV0Message(lookups))
          edited.signatures[0] = SIGNATURE
          return edited
        },
      }
      expect(await (await magicBlock.open(pricing, options())).deposit(10_010_000n, onSigned, route())).toBe(SIGNED)
      expect(VersionedTransaction.deserialize(sent[0]!).message.compiledInstructions).toHaveLength(2)
      expect(noted).toEqual([`${SIGNED} ${OUR_BLOCKHASH.lastValidBlockHeight} after 0 sent`])
    })

    it('does not send a transfer whose signature could not be recorded', async () => {
      const failing = async () => {
        throw new Error('QuotaExceededError')
      }
      await expect((await open()).deposit(10_010_000n, failing, route())).rejects.toMatchObject({ outcome: 'failed' })
      expect(sent).toEqual([])
    })

    it.each([
      [403, 'refused'],
      [451, 'refused'],
      [400, 'failed'],
      [500, 'failed'],
    ])('maps an API answer %i, before anything is signed, to %s', async (status, outcome) => {
      api.status = status
      await expect(deposit()).rejects.toMatchObject({ outcome })
      expect(signed).toHaveLength(0)
    })

    it('reports a send or confirmation failure after signing as unknown with the tx, and a tx that failed on chain as failed', async () => {
      vi.spyOn(ownerRpc, 'sendRawTransaction').mockRejectedValueOnce(new Error('fetch failed'))
      await expect(deposit()).rejects.toMatchObject({ outcome: 'unknown', tx: SIGNED })
      confirmed = new Error('block height exceeded')
      await expect(deposit()).rejects.toMatchObject({ outcome: 'unknown', tx: SIGNED })
      confirmed = { value: { err: { InstructionError: [2, { Custom: 1 }] } } }
      const failed = await deposit().catch((error: unknown) => error)
      expect(failed).toBeInstanceOf(RailError)
      expect(failed).toMatchObject({ outcome: 'failed', tx: SIGNED })
    })
  })

  describe('exit: the private account (the owner here) sends to a fresh wallet, keeping the main wallet out', () => {
    let wallet: Address
    let fresh: Address
    const exit = async () => (await open({ keepOut: [wallet] })).deposit(10_010_000n, onSigned, { ...route(), to: fresh })

    beforeEach(() => {
      wallet = key().toBase58() as Address
      fresh = key().toBase58() as Address
    })

    it('pays a fresh wallet that keepOut does not name, asking MagicBlock for owner → fresh wallet, sent on the owner RPC', async () => {
      expect(await exit()).toBe(SIGNED)
      expect(requests).toMatchObject([{ from: main, to: fresh }])
      expect(signed[0]!.message.recentBlockhash).toBe(OUR_BLOCKHASH.blockhash)
      expect(sent).toHaveLength(1)
    })

    it('refuses a transfer naming the fresh wallet or its USDC account, through the lookup table or in plain bytes', async () => {
      for (const account of await walletLinks(fresh)) {
        answers(transfer({ loaded: [new PublicKey(account)] }))
        await refusedUnsigned(exit(), account)
        answers(transfer({ destination: new PublicKey(account) }))
        await refusedUnsigned(exit(), account)
      }
    })

    it('refuses a transfer naming the main wallet or its USDC account, through the lookup table or in plain bytes', async () => {
      for (const account of await walletLinks(wallet)) {
        answers(transfer({ loaded: [new PublicKey(account)] }))
        await refusedUnsigned(exit(), account)
        answers(transfer({ destination: new PublicKey(account) }))
        await refusedUnsigned(exit(), account)
      }
    })
  })

  describe('arrivals', () => {
    it('adds up payouts out of MagicBlock vault to the destination after the deposit, newest tx first, over the recipient RPC only', async () => {
      payouts = [
        { signature: 'before-deposit', slot: 100, to: alias, amount: 7n * USDC },
        { signature: 'first', slot: 120, to: alias, amount: 5n * USDC },
        { signature: 'failed', slot: 125, to: alias, amount: 5n * USDC, err: true },
        { signature: 'second', slot: 130, to: alias, amount: 5n * USDC },
        { signature: 'someone-else', slot: 131, to: key().toBase58(), amount: 5n * USDC },
      ]
      expect(await (await open()).arrived!(alias, SIGNED)).toEqual({ amount: 10n * USDC, tx: 'second' })
      expect(reads.filter(({ method }) => method === 'getTransaction').map(({ params }) => params[0])).toEqual(['second', 'first'])
    })

    it("never counts USDC that reached the alias from anywhere but MagicBlock's vault, even through MagicBlock's program", async () => {
      payouts = [
        { signature: 'another-rail', slot: 120, to: alias, amount: 5n * USDC, source: key().toBase58() },
        { signature: 'vault-paid-less', slot: 121, to: alias, amount: 5n * USDC, vaultOut: 5n * USDC - 1n },
        { signature: 'vault-paid-in', slot: 122, to: alias, amount: 5n * USDC, vaultOut: -5n * USDC },
      ]
      expect(await (await open()).arrived!(alias, SIGNED)).toEqual({ amount: 0n, tx: undefined })
    })

    it('pages back through the USDC account history until it reaches the deposit', async () => {
      const source = key().toBase58()
      payouts = Array.from({ length: 1_001 }, (_, i) => ({ signature: `p${i}`, slot: 200 + i, to: alias, amount: 1n, source }))
      payouts.push({ signature: 'oldest-payout', slot: 150, to: alias, amount: 5n * USDC })
      expect(await (await open()).arrived!(alias, SIGNED)).toEqual({ amount: 5n * USDC, tx: 'oldest-payout' })
      expect(reads.filter(({ method }) => method === 'getSignaturesForAddress')).toHaveLength(2)
    }, 20_000)

    it("refuses to guess when the owner's RPC does not know the deposit", async () => {
      await expect((await open()).arrived!(alias, 'unknown-deposit')).rejects.toThrow('does not know the deposit')
    })
  })

  it.each([
    ['nothing to keep out', { keepOut: [] }, 'keepOut is empty'],
    ['a SOL plan', { token: 'SOL' }, 'USDC only'],
  ])('refuses to open with %s', async (_, overrides, error) => {
    await expect(magicBlock.open(owner(), options(overrides) as Parameters<typeof magicBlock.open>[1])).rejects.toThrow(error)
  })

  it('holds nothing and never withdraws: MagicBlock pays out by itself', async () => {
    const session = await open()
    expect(await session.balance()).toBe(0n)
    await expect(session.withdrawTo(alias, 5n * USDC)).rejects.toMatchObject({ outcome: 'failed' })
    expect(requests).toEqual([])
  })

  describe('planning', () => {
    it.each(Object.keys(MAGICBLOCK_LEVELS) as (keyof typeof MAGICBLOCK_LEVELS)[])(
      'plans one %s arrival that MagicBlock splits into equal round parts, whose deposit plus fee fits the typed amount',
      async (level) => {
        const { fee } = await (await open()).terms()
        const { split, maxDelayMs } = MAGICBLOCK_LEVELS[level]
        for (const typed of [25n * USDC, 101n * USDC, 1_234_567_891n, 98_765n * USDC]) {
          if (typed < BigInt(split) * 5_005_000n) continue
          const [arrival, ...more] = planMagicBlock(typed, level)
          expect(more).toEqual([])
          expect(arrival!.atMs).toBe(maxDelayMs)
          const parts = buildSplitPlanOfMagicBlockProgram(arrival!.amount, split)
          expect(new Set(parts).size).toBe(1)
          expect(parts[0]! % (5n * USDC)).toBe(0n)
          expect(String(parts[0]).replace(/0+$/, '').length).toBeLessThanOrEqual(2)
          const sent = grossFor(arrival!.amount, fee)
          expect(sent).toBe(arrival!.amount + arrival!.amount / 1_000n)
          expect(sent).toBeLessThanOrEqual(typed)
          expect(parts[0]).not.toBe(sent)
        }
      },
    )

    it('refuses a deposit too small for one 5 USDC part each', () => {
      expect(() => planMagicBlock(10_009_999n, 'fast')).toThrow('too small')
      expect(planMagicBlock(10_010_000n, 'fast')).toEqual([{ amount: 10n * USDC, atMs: MAGICBLOCK_LEVELS.fast.maxDelayMs }])
    })
  })
})

function buildSplitPlanOfMagicBlockProgram(amount: bigint, split: number): bigint[] {
  const n = BigInt(split)
  const quantum = 5n * USDC
  const equal = ((amount / n) / quantum) * quantum
  if (equal > 0n && equal * n === amount) return Array(split).fill(equal)
  const prefix = split > 1 ? ((amount / (n - 1n)) / quantum) * quantum : 0n
  if (prefix > 0n && prefix * (n - 1n) < amount) return [...Array(split - 1).fill(prefix), amount - prefix * (n - 1n)]
  const chunk = amount / n
  return [...Array(split - 1).fill(chunk), amount - chunk * (n - 1n)]
}

function lookupState(addresses: PublicKey[]) {
  return { deactivationSlot: BigInt('18446744073709551615'), lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, addresses }
}
