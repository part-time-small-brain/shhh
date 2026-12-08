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
import { cloakRequest, noteKeyMessage, sameBytes, signDeterministic, USDC_MINT as USDC } from '@shhh/core'
import { getBase58Decoder, type SignatureDictionary, type TransactionPartialSigner } from '@solana/kit'
import { VersionedMessage, VersionedTransaction } from '@solana/web3.js'
import { beforeSending, grossTo, messageOf, openChecks, serializer, signGuarded, untilBalance } from './guarded.ts'
import { RAIL_META } from './meta.ts'
import { type RailAdapter, RailError } from './rail.ts'

const MIN_WITHDRAWAL = 1_000_000n
const POLL_MS = 10_000
const APPROVAL_TOO_SLOW = /^The wallet approval took \d+ seconds, and Cloak requests stay valid for \d+ seconds /

type Latest = { blockhash: string; lastValidBlockHeight: bigint }

export const cloak: RailAdapter = {
  id: 'cloak',
  name: RAIL_META.cloak.name,
  hides: { link: true, amount: false },
  terms: (recipient) => poolTerms(createCloakRpc(recipient.rpcEndpoint)),

  async open(owner, options) {
    const { connections, origin, plan, token } = options
    if (token !== 'USDC') throw new Error('Cloak plans move USDC only')
    const { ownerLinks, linked } = await openChecks(owner.address, options)
    const signature = await signDeterministic(owner, noteKeyMessage(origin, owner.address, plan))
    const seed = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(signature)))
    const ownerUtxoKeypair = await deriveUtxoKeypairFromSpendKey(deriveSpendKey(seed).sk_spend)
    const nk = getNkFromUtxoPrivateKey(ownerUtxoKeypair.privateKey)
    const nkHex = Array.from(nk, (byte) => byte.toString(16).padStart(2, '0')).join('')
    let registered: Promise<void> | undefined
    const register = () =>
      (registered ??= beforeSending(() =>
        registerViewingKey(CLOAK_PRODUCTION_RELAY_URL, owner.address, nk, async (message) => {
          const asked = cloakRequest(owner.address, message)
          if (typeof asked !== 'object' || asked.registers !== nkHex) throw new RailError('failed', 'Cloak asked to register a key other than this plan\'s')
          return owner.signMessage(message)
        }),
      ).catch((error: unknown) => {
        registered = undefined
        throw error
      }))
    const recipientRpc = createCloakRpc(connections.recipient.rpcEndpoint)
    const keys = {
      programId: CLOAK_PROGRAM_ID,
      relayUrl: CLOAK_PRODUCTION_RELAY_URL,
      chainNoteViewingKeyNk: nk,
      ownerUtxoKeypair,
      enforceViewingKeyRegistration: false,
    }

    const serial = serializer()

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

    const terms = () => poolTerms(recipientRpc)

    return {
      terms,
      balance,

      async deposit(amount, onSigned) {
        if (amount <= 0n) throw new RailError('failed', `amount out of range: ${amount}`)
        let latest: Latest | undefined
        let signed: string | undefined
        let refusal: RailError | undefined
        const ownerRpc = refusingLinked(createCloakRpc(connections.owner.rpcEndpoint), linked, (error) => (refusal ??= error))
        const signer: TransactionPartialSigner = {
          address: owner.address,
          async signTransactions(transactions) {
            const signatures: SignatureDictionary[] = []
            for (const wired of transactions) {
              try {
                if (refusal) throw refusal
                if (signed) throw new RailError('failed', 'the rail asked the owner to sign a second deposit transaction')
                const transaction = new VersionedTransaction(VersionedMessage.deserialize(new Uint8Array(wired.messageBytes)))
                if (!latest || transaction.message.recentBlockhash !== latest.blockhash) {
                  throw new RailError('failed', 'the deposit uses a blockhash the adapter did not fetch')
                }
                if (!invokes(transaction, CLOAK_PROGRAM_ID)) throw new RailError('failed', 'the owner only signs the Cloak deposit itself')
                const { lastValidBlockHeight } = latest
                const done = await signGuarded(owner, transaction, { connection: connections.owner, linked, tables: RAIL_META.cloak })
                if (!sameBytes(done.message.serialize(), wired.messageBytes)) {
                  throw new RailError('failed', 'the wallet changed the deposit while signing, and Cloak only takes the signature: pick another rail or wallet')
                }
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
          await register()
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
        const gross = await grossTo(to, amount, ownerLinks, terms)
        return serial(async () => {
          await register()
          const { utxos } = await notes(recipientRpc)
          const inputs = utxos.slice(0, 2)
          if (total(inputs) < gross) throw new RailError('failed', 'the two largest rail notes do not cover this withdrawal')
          let requests = 0
          const signMessage = async (message: Uint8Array) => {
            if (cloakRequest(owner.address, message) !== 'relay') {
              throw new RailError('failed', 'a Cloak withdrawal only signs its relay request')
            }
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
          await untilBalance(async () => total((await notes(recipientRpc)).utxos), total(utxos) - gross, tx, POLL_MS)
          return tx
        })
      },
    }
  },
}

function poolTerms(rpc: CloakRpc) {
  return beforeSending(async () => {
    const config = await readPoolFeeConfig(rpc, USDC)
    return {
      minWithdrawal: MIN_WITHDRAWAL,
      fee: (gross: bigint) => config.fixedFee + (gross * config.variableNumerator) / config.variableDenominator,
    }
  })
}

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

// The SDK fetches the relay-named lookup table itself, before our signer sees the transaction.
function refusingLinked(rpc: CloakRpc, linked: readonly string[], refused: (error: RailError) => void): CloakRpc {
  return new Proxy(rpc, {
    get(target, property, receiver) {
      const method: unknown = Reflect.get(target, property, receiver)
      if (typeof method !== 'function') return method
      return (...args: unknown[]) => {
        const asked = JSON.stringify(args, (_, value: unknown) => (typeof value === 'bigint' ? String(value) : value))
        const hit = linked.find((account) => asked.includes(account))
        if (hit) {
          const error = new RailError('failed', `the rail asked the owner's RPC about linked address ${hit}`)
          refused(error)
          throw error
        }
        return method.apply(target, args)
      }
    },
  })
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
