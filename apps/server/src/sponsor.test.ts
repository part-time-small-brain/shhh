import {
  ata,
  createAta,
  deposit,
  lockCloseAuthority,
  liquidate,
  openUser,
  type PhoenixAccounts,
  placeMarketOrder,
  poolKeys,
  poolTransaction,
  userAccount,
  withdraw,
} from '@nameless/sdk'
import {
  AccountRole,
  type Address,
  address,
  appendTransactionMessageInstructions,
  type Blockhash,
  compileTransaction,
  createNoopSigner,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  type Instruction,
  pipe,
  setTransactionMessageConfig,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  type TransactionSigner,
} from '@solana/kit'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { addressBucket, clientIp, type Kora, Refused, sponsorService, windowed } from './sponsor.ts'

const SIGNERS = [
  'So11111111111111111111111111111111111111112',
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
]
const LIFETIME = { blockhash: '11111111111111111111111111111111' as Blockhash, lastValidBlockHeight: 0n }
const sponsor = createNoopSigner(address('4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T'))
const alias = createNoopSigner(address('9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM'))
const other = createNoopSigner(address('CFupopDymBDnia6zh8vRxY6oKJp8WPaKahv4ooFebyEw'))
const phoenix: PhoenixAccounts = {
  globalVault: address('csZXgw2G58hbiWc9ndxaxrQVYVvqdXgQzYLuznEzHJu'),
  perpAssetMap: address('2nHGAaEw3D5dd4hVueaUNoygkQFmoeKqRQWnSPqSMFUC'),
  withdrawQueue: address('3c3NTwpg7yW91FxijkHBXwVH1xUifun3Z8TC5eW5Si3K'),
  globalTraderIndex: [address('HCrPXLByGqRh2szQi3gj7oRdRVBNi1gccAyn4CQCT3HK')],
  activeTraderBuffer: [address('2U32rSzzrQS3eVmGHsnbw5kcqKF3wQXpHGd3hMq5YJok')],
}

const wire = (instructions: Instruction[], feePayer: TransactionSigner = sponsor) =>
  getBase64EncodedWireTransaction(compileTransaction(poolTransaction(feePayer, LIFETIME, instructions)))
const aliasDeposit = async (signer: TransactionSigner = alias) => deposit(signer, await poolKeys(), phoenix, 1n)
const aliasWithdraw = async (signer: TransactionSigner = alias, amount = 1_000_000n) =>
  withdraw(signer, await poolKeys(), phoenix, await ata(signer.address, address('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')), amount)
const aliasOrder = async (reduceOnly: boolean, signer: TransactionSigner = alias) =>
  placeMarketOrder(signer, await poolKeys(), phoenix, {
    marketIndex: 0,
    orderbook: address('71Si24E4uc3oCaPbPZTozC1ptSNNqygjjebxSmErSsC2'),
    side: 'sell',
    baseLots: 1n,
    limitPriceTicks: 1n,
    reduceOnly,
  })

function service(lamportsPerHour = 1_000_000_000, kora?: Kora, exitLamportsPerHour = 1_000_000_000) {
  const calls: Record<string, unknown>[] = []
  const logs: string[] = []
  const fake: Kora = async (method, params) => {
    calls.push({ method, ...params })
    return { signature: 'sig' }
  }
  const { send } = sponsorService(
    kora ?? fake,
    sponsor.address,
    (event) => logs.push(event),
    lamportsPerHour,
    exitLamportsPerHour,
  )
  return { send, calls, logs }
}

describe('sponsor checks', () => {
  it('forwards an alias open_user that only uses the sponsor as rent payer, unchanged', async () => {
    const { send, calls } = service()
    const transaction = wire([await openUser(alias, sponsor)])
    expect(await send(transaction, '1.1.1.1')).toEqual({ status: 200, body: { signature: 'sig' } })
    expect(calls).toEqual([{ method: 'signAndSendTransaction', transaction }])
  })

  it('forwards deposits where the sponsor is only the fee payer', async () => {
    expect((await service().send(wire([await aliasDeposit()]), '1.1.1.1')).status).toBe(200)
  })

  it('refuses each way the sponsor could pay for more than fees and open_user rent', async () => {
    const keys = await poolKeys()
    const depositData = (await aliasDeposit()).data
    const cases: [string, string, string][] = [
      ['v0', 'only v1', getBase64EncodedWireTransaction(compileTransaction(pipe(
        createTransactionMessage({ version: 0 }),
        (m) => setTransactionMessageFeePayerSigner(sponsor, m),
        (m) => setTransactionMessageLifetimeUsingBlockhash(LIFETIME, m),
        (m) => appendTransactionMessageInstructions([{ programAddress: address('82Rp5NUG8AbYtBqEtXX7dGrVSQiwBn8rFSHCD1BoFRu4'), accounts: [{ address: alias.address, role: AccountRole.READONLY_SIGNER, signer: alias } as never], data: depositData } as Instruction], m),
      )))],
      ['a third key pays fees', 'fee payer', wire([await aliasDeposit()], other)],
      ['another program', 'only pool program', wire([{
        programAddress: address('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'),
        accounts: [{ address: alias.address, role: AccountRole.READONLY_SIGNER, signer: alias } as never],
        data: depositData,
      } as Instruction])],
      ['no instructions', 'exactly one alias', wire([])],
      ['two aliases sign', 'exactly one alias', wire([await aliasDeposit(), await aliasDeposit(other)])],
      ['liquidate', 'not sponsored', wire([await liquidate(alias, await userAccount(alias.address), keys, phoenix, 0, phoenix.perpAssetMap)])],
      ['sponsor signs a deposit', 'exactly one alias', wire([await aliasDeposit(sponsor)])],
      ['withdraw to the sponsor', 'only pay rent', wire([await withdraw(alias, keys, phoenix, sponsor.address, 1n)])],
      ['sponsor opens its own account', 'exactly one alias', wire([await openUser(sponsor, sponsor)])],
      ['own priority fee', 'transaction policy', getBase64EncodedWireTransaction(compileTransaction(
        setTransactionMessageConfig({ priorityFeeLamports: 1n }, poolTransaction(sponsor, LIFETIME, [await aliasDeposit()])),
      ))],
      ['garbage', 'not a valid transaction', Buffer.from('not a transaction').toString('base64')],
    ]
    for (const [name, reason, transaction] of cases) {
      const { send, calls } = service()
      const reply = await send(transaction, '1.1.1.1')
      expect(reply.status, name).toBe(400)
      expect(String(reply.body.error), name).toContain(reason)
      expect(calls, name).toEqual([])
    }
  })
})

describe("the private account's USDC account", () => {
  const USDC = address('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')
  const setup = async (owner: Address = alias.address, mint: Address = USDC, lockTo?: Address) => {
    const pool = lockTo ?? (await poolKeys()).pool
    return [
      await openUser(alias, sponsor),
      await createAta(sponsor, owner, mint),
      lockCloseAuthority(alias, await ata(owner, mint), pool),
    ]
  }

  it('is created and locked against closing with its pool account, paid by the sponsor and counted in the budget', async () => {
    const { send, calls } = service()
    expect((await send(wire(await setup()), '1.1.1.1')).status).toBe(200)
    expect(calls).toHaveLength(1)
    const tight = service(3_567_840 + 2_039_279)
    expect((await tight.send(wire(await setup()), '1.1.1.1')).status).toBe(503)
  })

  it('is refused for any other program, payer, owner, mint, account, order, data, lock authority or count, and without open_user or the lock', async () => {
    const [open, create, lock] = await setup()
    const TOKEN_2022 = address('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb')
    const plain = { ...create!, data: new Uint8Array([0]) }
    const token2022 = {
      ...create!,
      accounts: create!.accounts!.map((meta, i) => (i === 5 ? { ...meta, address: TOKEN_2022 } : meta)),
    }
    const reordered = { ...create!, accounts: [...create!.accounts!].reverse() }
    const swapped = (ix: Instruction, slot: number) => ({
      ...ix,
      accounts: ix.accounts!.map((meta, i) => (i === slot ? { address: other.address, role: AccountRole.WRITABLE } : meta)),
    })
    const cases: [string, string][] = [
      ['other owner', wire(await setup(other.address))],
      ['other mint', wire(await setup(alias.address, address('So11111111111111111111111111111111111111112')))],
      ['unlocked', wire([open!, create!])],
      ['locked to the alias', wire(await setup(alias.address, USDC, alias.address))],
      ['lock without create', wire([open!, lock!])],
      ['locks another account', wire([open!, create!, lockCloseAuthority(alias, await ata(other.address, USDC), (await poolKeys()).pool)])],
      ['without open_user', wire([await aliasDeposit(), create!, lock!])],
      ['twice', wire([open!, create!, lock!, create!])],
      ['locked twice', wire([open!, create!, lock!, lock!])],
      ['alias pays the create', wire([open!, await createAta(alias, alias.address, USDC), lock!])],
      ['create under another program', wire([open!, { ...create!, programAddress: address('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr') }, lock!])],
      ['lock under Token-2022', wire([open!, create!, { ...lock!, programAddress: TOKEN_2022 }])],
      ['reordered lock', wire([open!, create!, { ...lock!, accounts: [...lock!.accounts!].reverse() }])],
      ...create!.accounts!.map((_, slot): [string, string] => [`create account ${slot} swapped`, wire([open!, swapped(create!, slot), lock!])]),
      ...lock!.accounts!.map((_, slot): [string, string] => [`lock account ${slot} swapped`, wire([open!, create!, swapped(lock!, slot)])]),
      ['plain create', wire([open!, plain, lock!])],
      ['token-2022', wire([open!, token2022, lock!])],
      ['reordered accounts', wire([open!, reordered, lock!])],
    ]
    for (const [name, transaction] of cases) {
      const { send, calls } = service()
      expect((await send(transaction, '1.1.1.1')).status, name).toBe(400)
      expect(calls, name).toEqual([])
    }
  })
})

describe('concurrent requests', () => {
  it('reserve the budget before Kora answers, so a burst cannot overspend it', async () => {
    let release = () => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    const slow: Kora = async () => {
      await gate
      return { signature: 'sig' }
    }
    const { send } = sponsorService(slow, sponsor.address, () => {}, 2 * 60_000, 0)
    const signers = [alias, other, createNoopSigner(address('So11111111111111111111111111111111111111112'))]
    const transactions = await Promise.all(signers.map(async (signer) => wire([await aliasDeposit(signer)])))
    const burst = transactions.map((transaction, i) => send(transaction, `10.1.0.${i}`))
    await new Promise((resolve) => setTimeout(resolve, 50))
    release()
    const statuses = (await Promise.all(burst)).map((reply) => reply.status).sort()
    expect(statuses).toEqual([200, 200, 503])
  })

  it('gives the reservation back when Kora refuses', async () => {
    const refusing: Kora = async () => {
      throw new Refused('kora refused: simulation failed')
    }
    const { send } = sponsorService(refusing, sponsor.address, () => {}, 60_000, 0)
    for (let i = 0; i < 5; i++) expect((await send(wire([await aliasDeposit()]), '1.1.1.1')).status).toBe(400)
  })
})

describe('sponsor limits', () => {
  it('caps new user accounts per address without blocking other addresses or other instructions', async () => {
    const { send } = service()
    const open = wire([await openUser(alias, sponsor)])
    for (let i = 0; i < 3; i++) expect((await send(open, '1.1.1.1')).status).toBe(200)
    expect((await send(open, '1.1.1.1')).status).toBe(429)
    expect((await send(open, '2.2.2.2')).status).toBe(200)
    expect((await send(wire([await aliasDeposit(other)]), '1.1.1.1')).status).toBe(200)
  })

  it('caps one alias across many addresses', async () => {
    const { send } = service()
    const transaction = wire([await aliasDeposit()])
    for (let i = 0; i < 10; i++) expect((await send(transaction, `10.0.0.${i}`)).status).toBe(200)
    expect((await send(transaction, '10.0.1.1')).status).toBe(429)
  })

  it('counts a whole IPv6 /64 as one address', async () => {
    const { send } = service()
    const open = wire([await openUser(alias, sponsor)])
    for (const ip of ['2001:db8:1:2::1', '2001:db8:1:2::abcd', '2001:0db8:0001:0002:ffff::9']) {
      expect((await send(open, ip)).status).toBe(200)
    }
    expect((await send(open, '2001:db8:1:2:dead:beef:0:1')).status).toBe(429)
    expect((await send(open, '2001:db8:1:3::1')).status).toBe(200)
  })

  it('stops sponsoring when the hourly lamport budget is spent, counting open_user rent', async () => {
    const { send } = service(3_627_840)
    expect((await send(wire([await openUser(alias, sponsor)]), '1.1.1.1')).status).toBe(200)
    expect((await send(wire([await aliasDeposit(other)]), '2.2.2.2')).status).toBe(200)
    expect((await send(wire([await aliasDeposit(other)]), '3.3.3.3')).status).toBe(503)
  })

  it('keeps exits sponsored after spam spends the main budget, from a budget of their own', async () => {
    const { send } = service(3_627_840, undefined, 120_000)
    expect((await send(wire([await openUser(alias, sponsor)]), '1.1.1.1')).status).toBe(200)
    expect((await send(wire([await aliasDeposit(other)]), '2.2.2.2')).status).toBe(200)
    expect((await send(wire([await aliasDeposit(other)]), '3.3.3.3')).status).toBe(503)
    expect((await send(wire([await aliasOrder(false, other)]), '3.3.3.3')).status).toBe(503)
    expect((await send(wire([await aliasWithdraw(other)]), '3.3.3.3')).status).toBe(200)
    expect((await send(wire([await aliasOrder(true, other)]), '3.3.3.3')).status).toBe(200)
    expect((await send(wire([await aliasWithdraw(other)]), '3.3.3.3')).status).toBe(503)
  })

  it('charges a transaction that mixes an exit with anything else, or withdraws dust, to the main budget', async () => {
    const { send } = service(0, undefined, 1_000_000_000)
    expect((await send(wire([await aliasWithdraw(alias, 999_999n)]), '1.1.1.1')).status).toBe(503)
    expect((await send(wire([await aliasWithdraw(alias, 1_000_000n)]), '1.1.1.1')).status).toBe(200)
    expect((await send(wire([await aliasWithdraw(), await aliasDeposit()]), '1.1.1.1')).status).toBe(503)
    expect((await send(wire([await aliasWithdraw(), await aliasOrder(false)]), '1.1.1.1')).status).toBe(503)
    expect((await send(wire([await aliasWithdraw(), await aliasOrder(true)]), '1.1.1.1')).status).toBe(200)
  })

  it('caps exits per alias per hour so funded aliases cannot drain the exit budget', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { send } = service()
    const exit = wire([await aliasWithdraw()])
    for (let i = 0; i < 12; i++) {
      if (i === 10) vi.advanceTimersByTime(61_000)
      expect((await send(exit, `10.0.0.${i}`)).status).toBe(200)
    }
    expect((await send(exit, '10.0.1.1')).status).toBe(429)
    expect((await send(wire([await aliasWithdraw(other)]), '10.0.1.1')).status).toBe(200)
    vi.advanceTimersByTime(3_600_000)
    expect((await send(exit, '10.0.1.1')).status).toBe(200)
  })

  it('caps exits per address so many aliases behind one address cannot drain the exit budget', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { send } = service()
    const signers = Array.from({ length: 4 }, (_, i) => createNoopSigner(address(SIGNERS[i] ?? '')))
    let sent = 0
    for (const signer of signers) {
      for (let i = 0; i < 10 && sent < 30; i++, sent++) {
        expect((await send(wire([await aliasWithdraw(signer)]), '7.7.7.7')).status).toBe(200)
      }
      vi.advanceTimersByTime(61_000)
    }
    expect((await send(wire([await aliasWithdraw(signers[3])]), '7.7.7.7')).status).toBe(429)
    expect((await send(wire([await aliasWithdraw(signers[3])]), '8.8.8.8')).status).toBe(200)
  })

  it('refuses a transaction with nothing in it', async () => {
    const { send, calls } = service()
    expect((await send(wire([]), '1.1.1.1')).status).toBe(400)
    expect(calls).toEqual([])
  })

  it('forgets windows once they pass', () => {
    const limit = windowed(1, 1_000)
    limit.add('k', 1, 0)
    expect(limit.fits('k', 1, 999)).toBe(false)
    expect(limit.fits('k', 1, 1_000)).toBe(true)
    limit.prune(1_000)
    expect(limit.size()).toBe(0)
  })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('sponsor plumbing', () => {
  it('maps Kora refusals to 400 and Kora outages to 502, logging both without addresses', async () => {
    const refused = service(1_000_000_000, async () => {
      throw new Refused('kora refused: insufficient funds')
    })
    const down = service(1_000_000_000, async () => {
      throw new Error('kora signAndSendTransaction: HTTP 401')
    })
    const silent = service(1_000_000_000, async () => ({}))
    const transaction = wire([await aliasDeposit()])
    expect(await refused.send(transaction, '1.1.1.1')).toEqual({ status: 400, body: { error: 'kora refused: insufficient funds' } })
    expect((await down.send(transaction, '1.1.1.1')).status).toBe(502)
    expect((await silent.send(transaction, '1.1.1.1')).status).toBe(502)
    expect([...refused.logs, ...down.logs, ...silent.logs]).toEqual(['sponsor-refused', 'sponsor-error', 'sponsor-error'])
  })

  it('trusts only the hop the proxy appended, and only when told to', () => {
    expect(clientIp('6.6.6.6, 1.1.1.1', '10.0.0.1', true)).toBe('1.1.1.1')
    expect(clientIp('6.6.6.6, 1.1.1.1', '10.0.0.1', false)).toBe('10.0.0.1')
    expect(clientIp(undefined, '10.0.0.1', true)).toBe('10.0.0.1')
    expect(addressBucket('::ffff:1.2.3.4')).toBe('1.2.3.4')
  })
})
