import { assertUnlinked, grossFor, noteKeyMessage, sameProvider, signDeterministic, walletLinks } from '@nameless/core'
import {
  type Address,
  address,
  decompileTransactionMessage,
  getAddressEncoder,
  getBase58Decoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  type Instruction,
  type Transaction,
} from '@solana/kit'
import { type Connection, PublicKey } from '@solana/web3.js'
import {
  createDepositContext,
  createRegistrationContext,
  createWithdrawalContext,
  deposit as depositIntoPool,
  type DepositResult,
  fetchRelayMinimumAmounts,
  isNimbusSolanaFlowError,
  loadNimbusSdk,
  type NimbusPlatform,
  openNimbusSession,
  readBalances,
  readRegistration,
  register,
  type SignatureSecretStore,
  syncNoteStore,
  type WalletStandardSigner,
  withdraw,
  type WithdrawalResult,
} from '@umbra-privacy/nimbus-solana-web'
import { wrapInSecret } from '@umbra-privacy/secret'
import { beforeSending, sameBytes } from './guarded.ts'
import { RAIL_META } from './meta.ts'
import { type RailAdapter, RailError } from './rail.ts'

const USDC = address('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')
const [POOL_PROGRAM] = RAIL_META.nimbus.programs
const USER_REGISTRY = 'user69YjhU8d8noiQy9H3zsPnSiT38DK8qZfmrWSLjL'
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
const ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'
const SYSTEM_PROGRAM = '11111111111111111111111111111111'
const CREATE_IDEMPOTENT = 1
const TRANSFER_CHECKED = 12
const TRANSFER_CHECKED_BYTES = 10
const STEPS = {
  registration: { programs: [USER_REGISTRY, POOL_PROGRAM], poolTag: 0 },
  deposit: { programs: [ATA_PROGRAM, TOKEN_PROGRAM, POOL_PROGRAM], poolTag: 24 },
} as const
const FEE_POLICY = new PublicKey('4JXa6asEd1JeV8VND5BooKNz2j4zXJJVjLtRGhCLiJ4X')
const FEE_POLICY_BYTES = 85
const DEPOSIT_BPS_AT = 37
const WITHDRAW_BPS_AT = 53
const BPS = 10_000n
const KEY_PLAN = 'nimbus'
const INDEXING_MS = 60_000
const POLL_MS = 3_000
const UNPOSTED = ['start', 'synced', 'prepared']

type Sign = (wire: Uint8Array) => Promise<Uint8Array>
type Step = keyof typeof STEPS
type Funding = { owner: Address; ownerUsdc: Address; platform: Address; platformUsdc: Address; amount: bigint }

export function nimbus({ gatewayToken, assetsBaseUrl }: { gatewayToken: string | undefined; assetsBaseUrl: string }): RailAdapter {
  return {
    id: 'nimbus',
    name: RAIL_META.nimbus.name,
    hides: { link: true, amount: false },

    async open(owner, { connections, keepOut, origin, token }) {
      if (!gatewayToken) throw new Error('Nimbus is off in this build: it was built without VITE_NIMBUS_GATEWAY_TOKEN')
      if (token !== 'USDC') throw new Error('Nimbus plans move USDC only')
      if (sameProvider(connections.owner.rpcEndpoint, connections.recipient.rpcEndpoint)) {
        throw new Error('the owner and recipient must use different RPC providers')
      }
      if (!keepOut.length) throw new Error('keepOut is empty: name the accounts the deposit must not touch')
      const signWire = owner.signWireTransaction
      if (!signWire) throw new Error("this wallet can't sign the version 1 transactions Nimbus deposits use: pick another rail or wallet")
      const signature = await signDeterministic(owner, noteKeyMessage(origin, owner.address, KEY_PLAN))
      const secret = new Uint8Array(await crypto.subtle.digest('SHA-512', new Uint8Array(signature)))
      const ownerLinks = await walletLinks(owner.address)
      const linked = (await Promise.all(keepOut.map(walletLinks))).flat()
      const blockhashes = new Map<string, number>()
      let sign: Sign | undefined
      const wallet = walletSigner(owner.address, async (wire) => {
        if (!sign) throw new RailError('failed', 'Nimbus asked the owner to sign outside a registration or deposit')
        return sign(wire)
      })
      const session = async (rpc: string, platform: Partial<NimbusPlatform>) => {
        const sdk = await loadNimbusSdk({ cluster: 'mainnet' }, { assetsBaseUrl, endpoints: { rpc }, proving: { threading: 'workers' }, platform })
        if (sdk.settings.assetPinning !== 'pinned') throw new Error('this Nimbus SDK build does not check its files')
        const opened = await openNimbusSession(sdk, { connectedWallet: wallet }, { gatewayToken, signatureSecretStore: holding(secret) })
        if (opened.kind !== 'opened') throw new Error('Nimbus did not open the session')
        return opened.session
      }
      const [ownerSession, recipientSession] = await beforeSending(() =>
        Promise.all([
          session(connections.owner.rpcEndpoint, { fetch: recordingBlockhashes(connections.owner.rpcEndpoint, blockhashes) }),
          session(connections.recipient.rpcEndpoint, {}),
        ]),
      )
      const platformUsdc = (await walletLinks(ownerSession.platformWallet))[1]!

      let queue: Promise<unknown> = Promise.resolve()
      function serial<T>(call: () => Promise<T>): Promise<T> {
        const next = queue.then(call, call)
        queue = next.catch(() => {})
        return next
      }

      async function signing<T>(handle: Sign, run: () => Promise<T>): Promise<T> {
        let refusal: unknown
        sign = (wire) =>
          handle(wire).catch((error: unknown) => {
            refusal ??= error
            throw error
          })
        try {
          const result = await run()
          if (refusal) throw refusal
          return result
        } catch (error) {
          throw refusal ?? error
        } finally {
          sign = undefined
        }
      }

      const guarded = async (wire: Uint8Array, step: Step, amount = 0n) => {
        const { messageBytes, lastValidBlockHeight } = await beforeSending(async () => {
          const { messageBytes, signatures } = getTransactionDecoder().decode(wire)
          const message = decompileTransactionMessage(getCompiledTransactionMessageDecoder().decode(messageBytes))
          const { programs, poolTag } = STEPS[step]
          if (message.version !== 1) throw new RailError('failed', `the owner only signs a version 1 Nimbus ${step}`)
          if (message.feePayer.address !== owner.address) throw new RailError('failed', `the owner must pay for its own Nimbus ${step}`)
          if (message.config?.priorityFeeLamports) throw new RailError('failed', `the owner pays no priority fee on a Nimbus ${step}`)
          if (Object.keys(signatures).sort().join() !== [owner.address, ownerSession.platformWallet].sort().join()) {
            throw new RailError('failed', `a Nimbus ${step} is signed by the owner and its Nimbus platform wallet only`)
          }
          const foreign = message.instructions.find((instruction) => !(programs as readonly string[]).includes(instruction.programAddress))
          if (foreign) throw new RailError('failed', `the Nimbus ${step} calls ${foreign.programAddress}, which it never needs`)
          const pool = message.instructions.filter((instruction) => instruction.programAddress === POOL_PROGRAM)
          if (pool.length !== 1 || pool[0]!.data?.[0] !== poolTag) {
            throw new RailError('failed', `the owner only signs a Nimbus ${step} that calls the Nimbus pool's ${step} instruction once`)
          }
          const lastValidBlockHeight = 'blockhash' in message.lifetimeConstraint ? blockhashes.get(message.lifetimeConstraint.blockhash) : undefined
          if (lastValidBlockHeight === undefined) throw new RailError('failed', 'the transaction uses a blockhash the adapter did not fetch')
          assertUnlinked({ messageBytes } as unknown as Transaction, linked)
          assertFundsPlatformWallet(message.instructions, { owner: owner.address, ownerUsdc: ownerLinks[1]!, platform: ownerSession.platformWallet, platformUsdc, amount })
          return { messageBytes, lastValidBlockHeight }
        })
        const signed = await signWire(wire)
        const decoded = getTransactionDecoder().decode(signed)
        if (!sameBytes(new Uint8Array(decoded.messageBytes), new Uint8Array(messageBytes))) {
          throw new RailError('failed', 'the wallet changed the transaction while signing')
        }
        const ownerSignature = decoded.signatures[owner.address]
        if (!ownerSignature) throw new RailError('failed', 'the wallet did not sign the transaction')
        return { wire: signed, signature: getBase58Decoder().decode(ownerSignature), lastValidBlockHeight }
      }

      async function registered() {
        if ((await beforeSending(() => readRegistration(ownerSession))).kind === 'registered') return
        const result = await signing(
          async (wire) => (await guarded(wire, 'registration')).wire,
          async () => register(await createRegistrationContext(ownerSession)),
        ).catch((error: unknown) => {
          throw refusalOf(error)
        })
        const ended = result.kind === 'submitted' ? result.submission.submission.kind : result.kind
        if (ended !== 'complete' && ended !== 'landed') throw new RailError('failed', `the Nimbus registration ended ${ended}; nothing was deposited`)
        const until = Date.now() + INDEXING_MS
        while ((await beforeSending(() => readRegistration(ownerSession))).kind !== 'registered') {
          if (Date.now() >= until) throw new RailError('failed', 'the registration landed but Nimbus has not seen it yet: deposit again in a minute')
          await new Promise((resolve) => setTimeout(resolve, POLL_MS))
        }
      }

      function balance() {
        return serial(() =>
          beforeSending(async () => {
            const synced = await syncNoteStore(recipientSession)
            if (synced.kind === 'unavailable') throw new Error(`Nimbus could not sync at ${synced.step}`)
            const balances = await readBalances(recipientSession)
            return balances.filter((entry) => entry.mint === USDC && entry.state === 'available').reduce((sum, entry) => sum + entry.total, 0n)
          }),
        )
      }

      async function terms() {
        const { withdrawBps } = await feePolicy(connections.recipient)
        const minimums = await beforeSending(() => fetchRelayMinimumAmounts(recipientSession.sdk))
        return {
          minWithdrawal: minimums.find((entry) => entry.mint === USDC)?.withdrawal ?? 0n,
          fee: (gross: bigint) => gross - (gross * BPS) / (BPS + withdrawBps),
        }
      }

      return {
        terms,
        balance,

        async deposit(amount, onSigned) {
          if (amount <= 0n) throw new RailError('failed', `amount out of range: ${amount}`)
          return serial(async () => {
            const { depositBps } = await feePolicy(connections.owner)
            if (depositBps !== 0n) throw new RailError('failed', `Nimbus now charges ${depositBps} bps on deposits, which the plan does not account for`)
            await registered()
            let tx: string | undefined
            try {
              const result = await signing(
                async (wire) => {
                  if (tx) throw new RailError('failed', 'Nimbus asked the owner to sign a second deposit transaction')
                  const signed = await guarded(wire, 'deposit', amount)
                  await beforeSending(() => onSigned({ signature: signed.signature, lastValidBlockHeight: signed.lastValidBlockHeight }))
                  tx = signed.signature
                  return signed.wire
                },
                async () => depositIntoPool(await createDepositContext(ownerSession), { mint: USDC, amount, recipient: ownerSession.walletAddress }),
              )
              return deposited(result, tx)
            } catch (error) {
              throw tx && !(error instanceof RailError && error.tx) ? new RailError('unknown', messageOf(error), tx) : refusalOf(error)
            }
          })
        },

        async withdrawTo(to, amount) {
          if (ownerLinks.includes(to)) throw new RailError('failed', 'refusing to send rail funds back to the wallet that deposited them')
          const { fee } = await terms()
          const gross = await beforeSending(async () => grossFor(amount, fee))
          return serial(async () => {
            let stage = 'start'
            let paid: bigint | undefined
            let result: WithdrawalResult
            try {
              result = await withdraw(
                await createWithdrawalContext(recipientSession),
                { mint: USDC, amount: gross, recipient: to },
                {
                  fees: 'deducted',
                  onProgress: (event) => {
                    stage = event.stage
                    if (event.stage === 'prepared') paid = event.amounts.payeeAmount
                  },
                },
              )
            } catch (error) {
              const unposted = UNPOSTED.includes(stage) || (isNimbusSolanaFlowError(error) && error.reason === 'committee-mismatched')
              throw unposted ? refusalOf(error) : new RailError('unknown', messageOf(error))
            }
            return paidOut(result, amount, paid)
          })
        },
      }
    },
  }
}

function assertFundsPlatformWallet(instructions: readonly Instruction[], { owner, ownerUsdc, platform, platformUsdc, amount }: Funding) {
  const creates = instructions.filter((instruction) => instruction.programAddress === ATA_PROGRAM)
  const transfers = instructions.filter((instruction) => instruction.programAddress === TOKEN_PROGRAM)
  const createsPlatformUsdc = (create: Instruction) =>
    sameBytes(new Uint8Array(create.data ?? []), new Uint8Array([CREATE_IDEMPOTENT])) &&
    accountsOf(create) === [owner, platformUsdc, platform, USDC, SYSTEM_PROGRAM, TOKEN_PROGRAM].join()
  const fundsPlatformUsdc = ({ data = new Uint8Array(), ...transfer }: Instruction) =>
    data.length === TRANSFER_CHECKED_BYTES &&
    data[0] === TRANSFER_CHECKED &&
    new DataView(data.buffer, data.byteOffset).getBigUint64(1, true) <= amount &&
    accountsOf(transfer) === [ownerUsdc, USDC, platformUsdc, owner].join()
  if (creates.length > 1 || transfers.length > 1 || !creates.every(createsPlatformUsdc) || !transfers.every(fundsPlatformUsdc)) {
    throw new RailError('failed', `a Nimbus deposit only creates its platform wallet's USDC account and moves at most ${amount} USDC base units into it from the owner's`)
  }
}

const accountsOf = (instruction: Pick<Instruction, 'accounts'>) => (instruction.accounts ?? []).map((account) => account.address).join()

function deposited(result: DepositResult, tx: string | undefined): string {
  if (result.kind !== 'submitted' || !tx) throw new RailError(tx ? 'unknown' : 'failed', `the Nimbus deposit ended ${result.kind}`, tx)
  const { kind } = result.submission.submission
  if (kind === 'landed') return tx
  throw new RailError(kind === 'unknown' ? 'unknown' : 'failed', `the Nimbus deposit ${kind}`, tx)
}

function paidOut(result: WithdrawalResult, amount: bigint, paid: bigint | undefined): string {
  if (result.kind === 'relay-refused') throw new RailError('failed', `the Nimbus relayer refused the withdrawal: ${result.code} ${result.detail}`)
  if (result.kind !== 'relayed') throw new RailError('failed', `Nimbus did not send the withdrawal: ${result.kind === 'refused' ? result.refusal.kind : result.kind}`)
  const { settlement } = result
  if (settlement.kind === 'failed') throw new RailError('failed', `the Nimbus withdrawal ${settlement.state}: ${settlement.failureCode}`)
  if (settlement.kind !== 'landed') throw new RailError('unknown', 'Nimbus relayed the withdrawal and it has not landed yet')
  const tx = getBase58Decoder().decode(settlement.signature)
  if (paid !== amount) throw new RailError('unknown', `Nimbus paid ${paid} instead of ${amount} in ${tx}`, tx)
  return tx
}

function refusalOf(error: unknown): RailError {
  if (error instanceof RailError) return error
  const message = messageOf(error)
  if (isNimbusSolanaFlowError(error) && error.reason === 'binding-mismatched') {
    return new RailError(
      'refused',
      'this wallet is already registered with Nimbus under another key (for example by the Umbra app), so nameless cannot register its own. Nothing moved: use another wallet or rail',
    )
  }
  if (isNimbusSolanaFlowError(error) && /the screener did not clear the transaction: .*\bdeny\b/i.test(message)) {
    return new RailError('refused', `the rail refused this: ${message}`)
  }
  return new RailError('failed', message)
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

function feePolicy(connection: Connection) {
  return beforeSending(async () => {
    const account = await connection.getAccountInfo(FEE_POLICY)
    if (account?.owner.toBase58() !== POOL_PROGRAM || account.data.length !== FEE_POLICY_BYTES) {
      throw new Error("Nimbus's fee policy is not the account layout this adapter reads")
    }
    const view = new DataView(account.data.buffer, account.data.byteOffset, account.data.byteLength)
    return { depositBps: view.getBigUint64(DEPOSIT_BPS_AT, true), withdrawBps: view.getBigUint64(WITHDRAW_BPS_AT, true) }
  })
}

function recordingBlockhashes(rpc: string, blockhashes: Map<string, number>): typeof fetch {
  return async (input, init) => {
    const response = await fetch(input, init)
    if (String(input) === rpc && typeof init?.body === 'string' && init.body.includes('"getLatestBlockhash"')) {
      const value = (await response.clone().json())?.result?.value
      if (value) blockhashes.set(value.blockhash, Number(value.lastValidBlockHeight))
    }
    return response
  }
}

function walletSigner(owner: Address, sign: Sign): WalletStandardSigner {
  return {
    account: {
      address: owner,
      publicKey: new Uint8Array(getAddressEncoder().encode(owner)),
      chains: ['solana:mainnet'],
      features: ['solana:signMessage', 'solana:signTransaction'],
    },
    signMessage: async () => {
      throw new RailError('failed', "nameless never signs Nimbus's own unlock message")
    },
    signTransaction: async (...inputs) => {
      const signed = []
      for (const { transaction } of inputs) signed.push({ signedTransaction: await sign(transaction) })
      return signed
    },
  }
}

function holding(secret: Uint8Array): SignatureSecretStore {
  return {
    readSignatureSecret: async () => ({ kind: 'found', signatureSecret: wrapInSecret(secret) }),
    writeSignatureSecret: async () => {},
    wipeSignatureSecret: async () => {},
  }
}
