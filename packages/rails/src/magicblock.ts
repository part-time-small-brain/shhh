import { type Chunk, grossFor, type PrivacyLevel, USDC_MINT as USDC, walletLinks } from '@shhh/core'
import { type Address, createSolanaRpc, getBase58Decoder, getBase64Encoder, type Signature } from '@solana/kit'
import { VersionedTransaction } from '@solana/web3.js'
import { beforeSending, messageOf, openChecks, refuseOwner, signGuarded } from './guarded.ts'
import { RAIL_META } from './meta.ts'
import { type RailAdapter, RailError, type Route } from './rail.ts'

const API = 'https://payments.magicblock.app/v1/spl/transfer'
const [PROGRAM] = RAIL_META.magicblock.programs
const VAULT = 'EgUQeWLDL8QyduApWvAPZcEitcNKQKdnNuvLm16Db8Dy'
const PRIVATE_TRANSFER = 25
// create and delegate the depositor's ephemeral token account; tag 2 would move any amount of its USDC
const SETUP = [0, 4]
const AMOUNT_OFFSET = 5
const EXACT_OUT_OFFSET = 13
const PART = 5_000_000n
const PAGE = 1_000
const MINUTE = 60_000
const HOUR = 60 * MINUTE

export const MAGICBLOCK_LEVELS: Record<PrivacyLevel, { split: number; minDelayMs: number; maxDelayMs: number }> = {
  fast: { split: 2, minDelayMs: 2 * MINUTE, maxDelayMs: 10 * MINUTE },
  max: { split: 5, minDelayMs: 6 * HOUR, maxDelayMs: 48 * HOUR },
}

const fee = (gross: bigint) => gross - (gross * 1_000n) / 1_001n
const TERMS = { minWithdrawal: PART, fee }

export function planMagicBlock(deposit: bigint, level: PrivacyLevel): Chunk[] {
  const { split, maxDelayMs } = MAGICBLOCK_LEVELS[level]
  const part = roundDown((deposit * 1_000n) / 1_001n / BigInt(split))
  if (part < PART) throw new Error(`deposit too small for ${level}`)
  return [{ amount: part * BigInt(split), atMs: maxDelayMs }]
}

export const magicBlock: RailAdapter = {
  id: 'magicblock',
  name: RAIL_META.magicblock.name,
  hides: { link: true, amount: false },
  terms: async () => TERMS,

  async open(owner, options) {
    const { connections, token } = options
    if (token !== 'USDC') throw new Error('MagicBlock plans move USDC only')
    const { ownerLinks, linked } = await openChecks(owner.address, options)
    const recipientRpc = createSolanaRpc(connections.recipient.rpcEndpoint)

    async function build(route: Route | undefined, amount: bigint) {
      if (!route) throw new RailError('failed', 'a MagicBlock deposit needs its destination and arrival')
      refuseOwner(route.to, ownerLinks)
      const [arrival, ...more] = route.chunks
      const level = Object.values(MAGICBLOCK_LEVELS).find(({ maxDelayMs }) => maxDelayMs === arrival?.atMs)
      if (!arrival || more.length || !level || arrival.amount % (BigInt(level.split) * PART) !== 0n) {
        throw new RailError('failed', 'not a MagicBlock plan: one arrival of equal 5 USDC multiples per level')
      }
      if (grossFor(arrival.amount, fee) !== amount) throw new RailError('failed', `the deposit ${amount} is not ${arrival.amount} plus MagicBlock's fee`)
      const response = await fetch(API, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          from: owner.address,
          to: route.to,
          mint: USDC,
          amount: Number(arrival.amount),
          visibility: 'private',
          fromBalance: 'base',
          toBalance: 'base',
          cluster: 'mainnet-private',
          minDelayMs: String(level.minDelayMs),
          maxDelayMs: String(level.maxDelayMs),
          split: level.split,
          exactOut: true,
        }),
      })
      if (response.status === 403 || response.status === 451) throw new RailError('refused', `MagicBlock refused this transfer (${response.status})`)
      if (!response.ok) throw new RailError('failed', `MagicBlock could not build the transfer (${response.status}): ${await response.text()}`)
      const { transactionBase64 } = (await response.json()) as { transactionBase64: string }
      const transaction = VersionedTransaction.deserialize(new Uint8Array(getBase64Encoder().encode(transactionBase64)))
      assertTransfer(transaction, owner.address, arrival.amount)
      return { transaction, destination: await walletLinks(route.to) }
    }

    async function paidTo(usdc: Address, signature: Signature) {
      const tx = await recipientRpc.getTransaction(signature, { encoding: 'json', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }).send()
      if (!tx?.meta) throw new Error(`could not read ${signature} on the recipient RPC`)
      const { meta } = tx
      const keys = [...tx.transaction.message.accountKeys, ...(meta.loadedAddresses?.writable ?? []), ...(meta.loadedAddresses?.readonly ?? [])]
      const change = (account: string) => {
        const at = keys.indexOf(account as Address)
        const amount = (balances: typeof meta.preTokenBalances) =>
          BigInt(balances?.find((balance) => balance.accountIndex === at && balance.mint === USDC)?.uiTokenAmount.amount ?? '0')
        return amount(meta.postTokenBalances) - amount(meta.preTokenBalances)
      }
      const paid = change(usdc)
      return paid > 0n && -change(VAULT) >= paid ? paid : 0n
    }

    return {
      terms: async () => TERMS,
      balance: async () => 0n,

      async withdrawTo() {
        throw new RailError('failed', 'MagicBlock pays out by itself: there is nothing to withdraw')
      },

      async deposit(amount, onSigned, route) {
        const { transaction, destination } = await beforeSending(() => build(route, amount))
        const latest = await beforeSending(() => connections.owner.getLatestBlockhash())
        transaction.message.recentBlockhash = latest.blockhash
        const signed = await signGuarded(owner, transaction, { connection: connections.owner, linked: [...linked, ...destination], tables: RAIL_META.magicblock })
        const signature = getBase58Decoder().decode(signed.signatures[0]!)
        await beforeSending(() => onSigned({ signature, lastValidBlockHeight: latest.lastValidBlockHeight }))
        let failure: unknown
        try {
          await connections.owner.sendRawTransaction(signed.serialize())
          failure = (await connections.owner.confirmTransaction({ signature, ...latest }, 'confirmed')).value.err
        } catch (error) {
          throw new RailError('unknown', messageOf(error), signature)
        }
        if (failure) throw new RailError('failed', `the deposit failed on chain: ${JSON.stringify(failure)}`, signature)
        return signature
      },

      async arrived(to, deposit) {
        const {
          value: [status],
        } = await connections.owner.getSignatureStatuses([deposit], { searchTransactionHistory: true })
        if (!status) throw new Error(`the owner's RPC does not know the deposit ${deposit}`)
        const usdc = (await walletLinks(to))[1]!
        let amount = 0n
        let tx: string | undefined
        let before: Signature | undefined
        for (;;) {
          const page = await recipientRpc.getSignaturesForAddress(usdc, before ? { limit: PAGE, before } : { limit: PAGE }).send()
          for (const entry of page) {
            if (entry.slot <= BigInt(status.slot)) return { amount, tx }
            const paid = entry.err ? 0n : await paidTo(usdc, entry.signature)
            if (paid > 0n) {
              amount += paid
              tx ??= entry.signature
            }
          }
          if (page.length < PAGE) return { amount, tx }
          before = page.at(-1)!.signature
        }
      },
    }
  },
}

function assertTransfer(transaction: VersionedTransaction, owner: Address, amount: bigint) {
  const { header, staticAccountKeys, compiledInstructions } = transaction.message
  if (header.numRequiredSignatures !== 1 || staticAccountKeys[0]?.toBase58() !== owner) {
    throw new RailError('failed', 'the MagicBlock transfer must be paid and signed by the depositing wallet alone')
  }
  if (compiledInstructions.some((instruction) => staticAccountKeys[instruction.programIdIndex]?.toBase58() !== PROGRAM)) {
    throw new RailError('failed', "the MagicBlock transfer calls a program other than MagicBlock's token program")
  }
  const tags = compiledInstructions.map((instruction) => instruction.data[0]!)
  if (new Set(tags).size !== tags.length || tags.some((tag) => tag !== PRIVATE_TRANSFER && !SETUP.includes(tag))) {
    throw new RailError('failed', 'the MagicBlock transfer does more than set up and send one transfer')
  }
  const transfers = compiledInstructions.filter((instruction) => instruction.data[0] === PRIVATE_TRANSFER)
  const data = transfers[0]?.data
  if (transfers.length !== 1 || !data || data.length <= EXACT_OUT_OFFSET) throw new RailError('failed', 'the MagicBlock transfer has no single private transfer')
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  if (view.getBigUint64(AMOUNT_OFFSET, true) !== amount || data[EXACT_OUT_OFFSET] !== 1) {
    throw new RailError('failed', `the MagicBlock transfer does not send exactly ${amount} to arrive`)
  }
}

function roundDown(amount: bigint): bigint {
  const step = 10n ** BigInt(Math.max(amount.toString().length - 2, 0))
  const round = step > PART ? step : PART
  return amount - (amount % round)
}
