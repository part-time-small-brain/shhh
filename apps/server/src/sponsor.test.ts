import {
  ata,
  closeAccount,
  createAta,
  deposit,
  lockCloseAuthority,
  liquidate,
  openUser,
  type PhoenixAccounts,
  poolKeys,
  poolTransaction,
  userAccount,
  withdraw,
} from '@shhh/sdk'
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
import { describe, expect, it, vi } from 'vitest'
import { addressBucket, checkBalance, clientIp, type Kora, koraClient, lowBalanceLamports, Refused, sponsorService, windowed } from './sponsor.ts'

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
function service(kora?: Kora) {
  const calls: Record<string, unknown>[] = []
  const logs: string[] = []
  const fake: Kora = async (method, params) => {
    calls.push({ method, ...params })
    return { signature: 'sig' }
  }
  const { send } = sponsorService(kora ?? fake, sponsor.address, (event) => logs.push(event))
  return { send, calls, logs }
}

describe('koraClient', () => {
  it("calls only a policy answer a refusal: after Kora's RPC error the transaction may have been sent", async () => {
    const answers = (code: number) => vi.stubGlobal('fetch', async () => Response.json({ error: { code, message: 'no' } }))
    answers(-32093)
    await expect(koraClient('http://kora', 'key')('signAndSendTransaction', {})).rejects.not.toBeInstanceOf(Refused)
    answers(-32000)
    await expect(koraClient('http://kora', 'key')('signAndSendTransaction', {})).rejects.toBeInstanceOf(Refused)
    vi.unstubAllGlobals()
  })
})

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

describe('closing an account', () => {
  it('sponsors the owner closing into itself or into the sponsor, and nothing else involving the sponsor', async () => {
    const keys = await poolKeys()
    for (const destination of [alias.address, sponsor.address]) {
      const { send, calls } = service()
      expect((await send(wire([await closeAccount(alias, alias.address, destination, keys)]), '1.1.1.1')).status).toBe(200)
      expect(calls).toHaveLength(1)
    }
    const close = await closeAccount(alias, alias.address, alias.address, keys)
    for (const at of [0, 4]) {
      const swapped = {
        ...close,
        accounts: (close.accounts ?? []).map((meta, i) => (i === at ? { ...meta, address: sponsor.address } : meta)),
      }
      const { send, calls } = service()
      expect((await send(wire([swapped]), '1.1.1.1')).status, `sponsor at ${at}`).toBe(400)
      expect(calls).toEqual([])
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

  it('is created and locked against closing with its pool account, paid by the sponsor', async () => {
    const { send, calls } = service()
    expect((await send(wire(await setup()), '1.1.1.1')).status).toBe(200)
    expect(calls).toHaveLength(1)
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
  it('reserve the per-alias limit before Kora answers, so a burst cannot overrun it', async () => {
    let release = () => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    const slow: Kora = async () => {
      await gate
      return { signature: 'sig' }
    }
    const { send } = sponsorService(slow, sponsor.address, () => {})
    const transaction = wire([await aliasDeposit()])
    const burst = Array.from({ length: 11 }, (_, i) => send(transaction, `10.1.0.${i}`))
    await new Promise((resolve) => setTimeout(resolve, 50))
    release()
    const statuses = (await Promise.all(burst)).map((reply) => reply.status)
    expect(statuses.filter((status) => status === 200)).toHaveLength(10)
    expect(statuses.filter((status) => status === 429)).toHaveLength(1)
  })

  it('gives the reservation back when Kora refuses', async () => {
    const refusing: Kora = async () => {
      throw new Refused('kora refused: simulation failed')
    }
    const { send } = sponsorService(refusing, sponsor.address, () => {})
    for (let i = 0; i < 12; i++) expect((await send(wire([await aliasDeposit()]), `10.2.0.${i}`)).status).toBe(400)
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

describe('sponsor plumbing', () => {
  it('maps Kora refusals to 400 and Kora outages to 502, logging both without addresses', async () => {
    const refused = service(async () => {
      throw new Refused('kora refused: insufficient funds')
    })
    const down = service(async () => {
      throw new Error('kora signAndSendTransaction: HTTP 401')
    })
    const silent = service(async () => ({}))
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

describe('sponsor balance', () => {
  it('logs when the sponsor runs low, and when its balance cannot be read, without throwing', async () => {
    const logs: [string, Record<string, unknown>][] = []
    const log = (event: string, data: Record<string, unknown>) => logs.push([event, data])
    await checkBalance(async () => 600_000_000n, 500_000_000n, log)
    expect(logs).toEqual([])
    await checkBalance(async () => 499_999_999n, 500_000_000n, log)
    expect(logs).toEqual([['sponsor-balance-low', { lamports: '499999999', lowLamports: '500000000' }]])
    await checkBalance(
      async () => {
        throw new Error('rpc down')
      },
      500_000_000n,
      log,
    )
    expect(logs.at(-1)).toEqual(['sponsor-balance-unknown', { error: 'rpc down' }])
  })

  it('falls back to 0.5 SOL when SPONSOR_LOW_BALANCE_LAMPORTS is unset or empty, never to a floor of zero', () => {
    expect([undefined, '', '1000'].map(lowBalanceLamports)).toEqual([500_000_000n, 500_000_000n, 1000n])
  })
})
