import {
  CLOAK_PRODUCTION_RELAY_URL,
  CLOAK_PROGRAM_ID,
  type CloakRpc,
  createCloakRpc,
  createRecoverableDepositUtxo,
  deriveSpendKey,
  deriveUtxoKeypairFromSpendKey,
  getNkFromUtxoPrivateKey,
  partialWithdraw,
  readPoolFeeConfig,
  recoverNotesFromIndex,
  registerViewingKey,
  riskQuoteRefusalOf,
  SettlementVerificationError,
  transact,
  type Utxo,
  UtxoAlreadySpentError,
} from '@cloak.dev/sdk'
import { grossFor, noteKeyMessage, signDeterministic, walletLinks } from '@nameless/core'
import { address, getBase58Decoder, type SignatureDictionary, type TransactionPartialSigner } from '@solana/kit'
import { VersionedMessage, VersionedTransaction } from '@solana/web3.js'
import { beforeSending, signGuarded } from './guarded.ts'
import { type RailAdapter, RailError } from './rail.ts'

const USDC = address('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')
const LOOKUP_TABLES = ['329p1x7iBASenvrerfEcBML4irzJph7dCbCR6yRemAxz', 'DJMC2S5QoQU7aXMYpFcAtTbw1i2aCKjAdhAhzJdm9b7A']
const MIN_WITHDRAWAL = 1_000_000n
const INDEXING_MS = 60_000
const POLL_MS = 10_000
const APPROVAL_TOO_SLOW = /^The wallet approval took \d+ seconds, and Cloak requests stay valid for \d+ seconds /

type Latest = { blockhash: string; lastValidBlockHeight: bigint }

export const cloak: RailAdapter = {
  id: 'cloak',
  name: 'Cloak',
  hides: { link: true, amount: false },

  async open(owner, { connections, keepOut, origin, plan, token }) {
    if (token !== 'USDC') throw new Error('Cloak plans move USDC only')
    if (new URL(connections.owner.rpcEndpoint).host === new URL(connections.recipient.rpcEndpoint).host) {
      throw new Error('the owner and recipient must use different RPC providers')
    }
    if (!keepOut.length) throw new Error('keepOut is empty: name the accounts the deposit must not touch')
    const signature = await signDeterministic(owner, noteKeyMessage(origin, owner.address, plan))
    const seed = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(signature)))
    const ownerUtxoKeypair = await deriveUtxoKeypairFromSpendKey(deriveSpendKey(seed).sk_spend)
    const nk = getNkFromUtxoPrivateKey(ownerUtxoKeypair.privateKey)
    await beforeSending(() => registerViewingKey(CLOAK_PRODUCTION_RELAY_URL, owner.address, nk, (message) => owner.signMessage(message)))
    const ownerLinks = await walletLinks(owner.address)
    const linked = (await Promise.all(keepOut.map(walletLinks))).flat()
    const recipientRpc = createCloakRpc(connections.recipient.rpcEndpoint)
    const keys = {
      programId: CLOAK_PROGRAM_ID,
      relayUrl: CLOAK_PRODUCTION_RELAY_URL,
      chainNoteViewingKeyNk: nk,
      ownerUtxoKeypair,
      enforceViewingKeyRegistration: false,
    }

    let queue: Promise<unknown> = Promise.resolve()
    function serial<T>(call: () => Promise<T>): Promise<T> {
      const next = queue.then(call, call)
      queue = next.catch(() => {})
      return next
    }

    function notes(connection: CloakRpc) {
      return beforeSending(async () => {
        const found = await recoverNotesFromIndex({
          relayUrl: CLOAK_PRODUCTION_RELAY_URL,
          connection,
          programId: CLOAK_PROGRAM_ID,
          poolMints: [USDC],
          viewingKeyNk: nk,
          ownerUtxoKeypair,
        })
        const utxos = found.notes.map((note) => note.utxo).filter((utxo) => utxo.mintAddress === USDC)
        return { utxos: utxos.sort((a, b) => (b.amount > a.amount ? 1 : -1)), pending: found.pending }
      })
    }

    async function balance() {
      return total((await serial(() => notes(recipientRpc))).utxos)
    }

    async function indexed(expected: bigint, tx: string) {
      const until = Date.now() + INDEXING_MS
      while (Date.now() < until) {
        if ((await notes(recipientRpc).then(({ utxos }) => total(utxos), () => undefined)) === expected) return
        await new Promise((resolve) => setTimeout(resolve, POLL_MS))
      }
      throw new RailError('unknown', `the rail has not indexed ${tx} yet`, tx)
    }

    function terms() {
      return beforeSending(async () => {
        const config = await readPoolFeeConfig(recipientRpc, USDC)
        return {
          minWithdrawal: MIN_WITHDRAWAL,
          fee: (gross: bigint) => config.fixedFee + (gross * config.variableNumerator) / config.variableDenominator,
        }
      })
    }

    return {
      terms,
      balance,

      async deposit(amount, onSigned) {
        if (amount <= 0n) throw new RailError('failed', `amount out of range: ${amount}`)
        let latest: Latest | undefined
        let signed: string | undefined
        let refusal: RailError | undefined
        const ownerRpc = createCloakRpc(connections.owner.rpcEndpoint)
        const signer: TransactionPartialSigner = {
          address: owner.address,
          async signTransactions(transactions) {
            const signatures: SignatureDictionary[] = []
            for (const wired of transactions) {
              try {
                if (signed) throw new RailError('failed', 'the rail asked the owner to sign a second deposit transaction')
                const transaction = new VersionedTransaction(VersionedMessage.deserialize(new Uint8Array(wired.messageBytes)))
                if (!latest || transaction.message.recentBlockhash !== latest.blockhash) {
                  throw new RailError('failed', 'the deposit uses a blockhash the adapter did not fetch')
                }
                if (!invokes(transaction, CLOAK_PROGRAM_ID)) throw new RailError('failed', 'the owner only signs the Cloak deposit itself')
                const { lastValidBlockHeight } = latest
                const done = await signGuarded(owner, transaction, { connection: connections.owner, linked, tables: LOOKUP_TABLES })
                const signature = getBase58Decoder().decode(done.signatures[0]!)
                await beforeSending(() => onSigned({ signature, lastValidBlockHeight: Number(lastValidBlockHeight) }))
                signed = signature
                signatures.push({ [owner.address]: done.signatures[0]! } as SignatureDictionary)
              } catch (error) {
                refusal ??= error instanceof RailError ? error : new RailError('failed', String(error))
                throw error
              }
            }
            return signatures
          },
        }
        return serial(async () => {
          const existing = await notes(ownerRpc)
          if (existing.utxos.length || existing.pending) throw new RailError('failed', 'this plan already has rail notes; deposit under a new plan')
          try {
            const { utxo, noteSalt } = await createRecoverableDepositUtxo({ amount, viewingKeyNk: nk, ownerUtxoKeypair, mintAddress: USDC })
            const result = await transact(
              { inputUtxos: [], outputUtxos: [utxo], externalAmount: amount, depositor: owner.address },
              {
                ...keys,
                connection: recordingBlockhash(ownerRpc, (value) => (latest = value)),
                signer,
                chainNoteSalt: noteSalt,
                relaySupplementalAlt: true,
                returnMerkleTree: false,
                maxRootRetries: 0,
              },
            )
            return result.signature
          } catch (error) {
            throw outcome(signed ? error : (refusal ?? error), signed !== undefined, signed)
          }
        })
      },

      async withdrawTo(to, amount) {
        if (ownerLinks.includes(to)) throw new RailError('failed', 'refusing to send rail funds back to the wallet that deposited them')
        const { fee } = await terms()
        const gross = await beforeSending(async () => grossFor(amount, fee))
        return serial(async () => {
          const { utxos } = await notes(recipientRpc)
          const inputs = utxos.slice(0, 2)
          if (total(inputs) < gross) throw new RailError('failed', 'the two largest rail notes do not cover this withdrawal')
          let requests = 0
          const signMessage = async (message: Uint8Array) => {
            const signature = await owner.signMessage(message)
            requests++
            return signature
          }
          let tx: string
          try {
            tx = (
              await partialWithdraw(inputs, to, gross, {
                ...keys,
                connection: recipientRpc,
                signMessage,
                walletPublicKey: owner.address,
                expectedMint: USDC,
                maxRootRetries: 1,
              })
            ).signature
          } catch (error) {
            const posted = requests - (APPROVAL_TOO_SLOW.test(messageOf(error)) ? 1 : 0)
            throw outcome(error, posted > 0)
          }
          await indexed(total(utxos) - gross, tx)
          return tx
        })
      },
    }
  },
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

function outcome(error: unknown, signed: boolean, tx?: string): RailError {
  const message = messageOf(error)
  if (error instanceof SettlementVerificationError) {
    return new RailError(error.outcome === 'failed' ? 'failed' : 'unknown', message, error.signature ?? tx)
  }
  if (signed) return new RailError('unknown', message, tx)
  if (error instanceof RailError) return error
  if (error instanceof UtxoAlreadySpentError) return new RailError('unknown', message)
  const refused = riskQuoteRefusalOf(error)
  if (refused) return new RailError(refused.retryable ? 'failed' : 'refused', `the rail refused this: ${message}`)
  return new RailError('failed', message)
}

function recordingBlockhash(rpc: CloakRpc, record: (latest: Latest) => void): CloakRpc {
  return new Proxy(rpc, {
    get(target, property, receiver) {
      if (property !== 'getLatestBlockhash') return Reflect.get(target, property, receiver)
      return (...args: Parameters<CloakRpc['getLatestBlockhash']>) => {
        const request = target.getLatestBlockhash(...args)
        return {
          send: async (...options: Parameters<typeof request.send>) => {
            const response = await request.send(...options)
            record(response.value)
            return response
          },
        }
      }
    },
  })
}

function invokes(transaction: VersionedTransaction, program: string): boolean {
  const keys = transaction.message.staticAccountKeys
  return transaction.message.compiledInstructions.some((instruction) => keys[instruction.programIdIndex]?.toBase58() === program)
}

function total(utxos: Utxo[]): bigint {
  return utxos.reduce((sum, utxo) => sum + utxo.amount, 0n)
}
