import {
  deposit,
  liquidate,
  openUser,
  type PhoenixAccounts,
  poolKeys,
  poolTransaction,
  userAccount,
} from '@nameless/sdk'
import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createNoopSigner,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  type Instruction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  type TransactionSigner,
} from '@solana/kit'
import { describe, expect, it } from 'vitest'
import { type Kora, sponsorService } from './sponsor.ts'

const LIFETIME = { blockhash: '11111111111111111111111111111111' as never, lastValidBlockHeight: 0n }
const sponsor = createNoopSigner(address('4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T'))
const alias = createNoopSigner(address('9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM'))
const phoenix: PhoenixAccounts = {
  globalVault: address('csZXgw2G58hbiWc9ndxaxrQVYVvqdXgQzYLuznEzHJu'),
  perpAssetMap: address('2nHGAaEw3D5dd4hVueaUNoygkQFmoeKqRQWnSPqSMFUC'),
  withdrawQueue: address('3c3NTwpg7yW91FxijkHBXwVH1xUifun3Z8TC5eW5Si3K'),
  globalTraderIndex: [address('HCrPXLByGqRh2szQi3gj7oRdRVBNi1gccAyn4CQCT3HK')],
  activeTraderBuffer: [address('2U32rSzzrQS3eVmGHsnbw5kcqKF3wQXpHGd3hMq5YJok')],
}

const wire = (instructions: Instruction[], feePayer: TransactionSigner = sponsor) =>
  getBase64EncodedWireTransaction(compileTransaction(poolTransaction(feePayer, LIFETIME, instructions)))

function service() {
  const calls: Record<string, unknown>[] = []
  const kora: Kora = async (method, params) => {
    calls.push({ method, ...params })
    return { signature: 'sig' }
  }
  return { sponsor: sponsorService(kora, sponsor.address), calls }
}

describe('sponsor', () => {
  it('forwards an alias open_user that only uses the sponsor as rent payer, unchanged', async () => {
    const { sponsor: send, calls } = service()
    const transaction = wire([await openUser(alias, sponsor)])
    expect(await send(transaction, 'ip')).toEqual({ status: 200, body: { signature: 'sig' } })
    expect(calls).toEqual([{ method: 'signAndSendTransaction', transaction }])
  })

  it('forwards deposits where the sponsor is only the fee payer', async () => {
    const { sponsor: send } = service()
    expect((await send(wire([await deposit(alias, await poolKeys(), phoenix, 1n)]), 'ip')).status).toBe(200)
  })

  it('refuses anything that would make the sponsor pay beyond fees and open_user rent', async () => {
    const keys = await poolKeys()
    const drain: Instruction = {
      programAddress: address('11111111111111111111111111111111'),
      accounts: [
        { address: sponsor.address, role: AccountRole.WRITABLE_SIGNER, signer: sponsor } as never,
        { address: alias.address, role: AccountRole.WRITABLE },
      ],
      data: new Uint8Array([2, 0, 0, 0, 0, 202, 154, 59, 0, 0, 0, 0]),
    }
    const sponsorAsDepositor = await deposit(sponsor, keys, phoenix, 1n)
    const sponsorAsAlias = await openUser(sponsor, sponsor)
    const cases = [
      ['system transfer', wire([await openUser(alias, sponsor), drain])],
      ['someone else pays fees', wire([await openUser(alias, sponsor)], alias)],
      ['liquidate is not sponsored', wire([await liquidate(alias, await userAccount(alias.address), keys, phoenix, 0, phoenix.perpAssetMap)])],
      ['sponsor signs a deposit', wire([sponsorAsDepositor])],
      ['sponsor opens its own user account', wire([sponsorAsAlias])],
      ['v0', getBase64EncodedWireTransaction(
        compileTransaction(
          pipe(
            createTransactionMessage({ version: 0 }),
            (m) => setTransactionMessageFeePayerSigner(sponsor, m),
            (m) => setTransactionMessageLifetimeUsingBlockhash(LIFETIME, m),
            (m) => appendTransactionMessageInstructions([sponsorAsDepositor], m),
          ),
        ),
      )],
      ['garbage', Buffer.from('not a transaction').toString('base64')],
    ] as const
    for (const [name, transaction] of cases) {
      const { sponsor: send, calls } = service()
      expect((await send(transaction, 'ip')).status, name).toBe(400)
      expect(calls, name).toEqual([])
    }
  })

  it('caps new user accounts per IP without blocking other IPs or other instructions', async () => {
    const { sponsor: send } = service()
    const open = wire([await openUser(alias, sponsor)])
    for (let i = 0; i < 3; i++) expect((await send(open, 'a')).status).toBe(200)
    expect((await send(open, 'a')).status).toBe(429)
    expect((await send(open, 'b')).status).toBe(200)
    expect((await send(wire([await deposit(alias, await poolKeys(), phoenix, 1n)]), 'a')).status).toBe(200)
  })

  it('reports a Kora refusal as a 400 with its reason', async () => {
    const { Refused } = await import('./sponsor.ts')
    const send = sponsorService(async () => {
      throw new Refused('kora refused: Program not in the allowed list')
    }, sponsor.address)
    expect(await send(wire([await openUser(alias, sponsor)]), 'ip')).toEqual({
      status: 400,
      body: { error: 'kora refused: Program not in the allowed list' },
    })
  })
})
