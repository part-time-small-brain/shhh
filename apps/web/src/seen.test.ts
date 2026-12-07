import { RAIL_META } from '@shhh/rails/meta'
import { ata, discriminator, POOL_PROGRAM, USDC_MINT } from '@shhh/sdk'
import { type Address, address, getBase58Decoder } from '@solana/kit'
import { describe, expect, it } from 'vitest'
import { type History, history, linkedSignatures, poolAccountHistory, type SeenTx, summarize, touching, verdict, walletSince, withLiquidations } from './seen.ts'

const PRIVACY_CASH = address('9fhQBbumKEFuXtMBDw8AaQyAjCorLGJQiS3skWZdQyQD')
const CLOAK = address('zh1eLd6rSphLejbFfJEneUwzHRfMKxgzrgkfwA6qRkW')
const NIMBUS = address('nimBUs55CbjkNfy8UvK48DqFTY7L2mdkmZMQC9mk6LK')
const MAGICBLOCK_TOKEN = address('SPLxh1LVZzEkX99H6rqYizhytLWPZVV296zyYDPagv2')
const MAGICBLOCK_DELEGATION = address('DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh')
const WSOL = address('So11111111111111111111111111111111111111112')
const MAIN = address('97rSMQUukMDjA7PYErccyx7ZxbHvSDaeXp2ig5BwSrTf')
const ALIAS = address('9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM')
const RELAYER = address('CFupopDymBDnia6zh8vRxY6oKJp8WPaKahv4ooFebyEw')
const FRESH = address('4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T')

type Fake = {
  keys: Address[]
  loaded?: Address[]
  program: Address
  balances?: [Address, Address, string, string][]
  lamports?: [number, number]
  missing?: boolean
  sig?: string
  instruction?: { tag: string; liquidated?: Address }
  throws?: boolean
  failed?: boolean
  tablesWithoutAddresses?: boolean
  at?: number
}

function rpcWith(owner: Address, txs: Fake[], fetched: string[] = [], listed: Address[] = []) {
  const send = <T>(value: T) => ({ send: async () => value })
  const entries = txs.map((tx, i) => ({ signature: tx.sig ?? `sig${i}`, blockTime: BigInt(tx.at ?? 1_700_000_000 - i) }))
  return {
    getSignaturesForAddress: (asked: Address, { limit }: { limit: number }) => {
      listed.push(asked)
      return send(entries.filter((_, i) => [...txs[i]!.keys, ...(txs[i]!.loaded ?? [])].includes(asked)).slice(0, limit))
    },
    getTransaction: (signature: string) => {
      fetched.push(signature)
      const tx = txs[entries.findIndex((entry) => entry.signature === signature)]!
      if (tx.throws) return { send: async () => Promise.reject(new Error('unsupported transaction version')) }
      if (tx.missing) return send(null)
      const balances = (pick: 0 | 1) =>
        (tx.balances ?? []).map(([balanceOwner, mint, ...amounts]) => ({ owner: balanceOwner, mint, uiTokenAmount: { amount: amounts[pick] } }))
      const at = tx.keys.indexOf(owner)
      const pre = tx.keys.map(() => 0)
      const post = tx.keys.map(() => 0)
      if (at >= 0 && tx.lamports) [pre[at], post[at]] = tx.lamports
      return send({
        blockTime: BigInt(tx.at ?? 1_700_000_000),
        transaction: {
          message: {
            accountKeys: tx.keys,
            addressTableLookups: tx.loaded || tx.tablesWithoutAddresses ? [{ accountKey: RELAYER }] : undefined,
            instructions: [
              {
                programIdIndex: [...tx.keys, ...(tx.loaded ?? [])].indexOf(tx.program),
                accounts: tx.instruction?.liquidated ? [0, 0, tx.keys.indexOf(tx.instruction.liquidated)] : [],
                data: tx.instruction ? getBase58Decoder().decode(new Uint8Array([...discriminator(tx.instruction.tag as 'liquidate'), 0, 0, 0])) : '',
              },
            ],
          },
        },
        meta: { err: tx.failed ? { InstructionError: [0, { Custom: 1 }] } : null, loadedAddresses: tx.tablesWithoutAddresses ? undefined : { writable: tx.loaded ?? [], readonly: [] }, preTokenBalances: balances(0), postTokenBalances: balances(1), preBalances: pre, postBalances: post },
      })
    },
  } as never
}

const clean: History = { txs: [], complete: true, unreadable: 0 }

describe('what the chain sees', () => {
  it('finds the main wallet loaded only through a lookup table, or only as the owner of another token account', async () => {
    const { txs } = await history(
      rpcWith(ALIAS, [
        { keys: [RELAYER, ALIAS, PRIVACY_CASH], loaded: [MAIN], program: PRIVACY_CASH },
        { keys: [RELAYER, ALIAS, PRIVACY_CASH], program: PRIVACY_CASH, balances: [[MAIN, WSOL, '0', '5']] },
        { keys: [RELAYER, ALIAS, PRIVACY_CASH], program: PRIVACY_CASH },
      ]),
      ALIAS,
    )
    expect(touching(txs, [MAIN]).map((tx) => tx.signature)).toEqual(['sig0', 'sig1'])
  })

  it('reads up to the cap and calls anything longer incomplete', async () => {
    const many = Array.from({ length: 301 }, (): Fake => ({ keys: [ALIAS, POOL_PROGRAM], program: POOL_PROGRAM }))
    const capped = await history(rpcWith(ALIAS, many), ALIAS)
    expect(capped.txs).toHaveLength(300)
    expect(capped.complete).toBe(false)
    expect(verdict(clean, capped, [], undefined).level).toBe('yellow')
  })

  it("asks the wallet RPC for the same transactions whatever the private account's start, and still lists the funding deposit", async () => {
    const txs: Fake[] = [
      { keys: [MAIN, PRIVACY_CASH], program: PRIVACY_CASH, at: 2_000 },
      { keys: [MAIN, PRIVACY_CASH], program: PRIVACY_CASH, at: 1_000 },
    ]
    const plain: string[] = []
    const bounded: string[] = []
    await history(rpcWith(MAIN, txs, plain), MAIN)
    const wallet = await history(rpcWith(MAIN, txs, bounded), MAIN, 1_500_000)
    expect(bounded).toEqual(plain)
    expect(wallet.txs.map((tx) => tx.signature)).toEqual(['sig0', 'sig1'])
    expect(wallet.complete).toBe(true)
  })

  it('counts a lookup-table transaction whose loaded accounts the RPC left out as unreadable', async () => {
    const account = await history(rpcWith(ALIAS, [{ keys: [ALIAS, POOL_PROGRAM], program: POOL_PROGRAM, tablesWithoutAddresses: true }]), ALIAS)
    expect(account.unreadable).toBe(1)
    expect(verdict(clean, account, [], undefined).level).toBe('yellow')
  })

  it('lists a transaction in both histories as one link', async () => {
    const both: Fake = { keys: [MAIN, ALIAS, PRIVACY_CASH], program: PRIVACY_CASH }
    const wallet = await history(rpcWith(MAIN, [both]), MAIN)
    const account = await history(rpcWith(ALIAS, [both]), ALIAS)
    expect(linkedSignatures(wallet, account, [MAIN], [ALIAS])).toEqual(['sig0'])
  })

  it('keeps reading when the RPC rejects one transaction, and counts it as unreadable', async () => {
    const account = await history(rpcWith(ALIAS, [{ keys: [ALIAS, POOL_PROGRAM], program: POOL_PROGRAM, throws: true }, { keys: [ALIAS, POOL_PROGRAM], program: POOL_PROGRAM }]), ALIAS)
    expect(account).toMatchObject({ unreadable: 1 })
    expect(account.txs).toHaveLength(1)
  })

  it("turns yellow when the wallet's Privacy Cash deposit and the private account's receipt are under an hour apart", async () => {
    const wallet = await history(rpcWith(MAIN, [{ keys: [MAIN, PRIVACY_CASH], program: PRIVACY_CASH, lamports: [40_000_000, 0], at: 1_000 }]), MAIN)
    const soon = await history(rpcWith(ALIAS, [{ keys: [RELAYER, ALIAS, PRIVACY_CASH], program: PRIVACY_CASH, lamports: [0, 10_000_000], at: 1_060 }]), ALIAS)
    const later = await history(rpcWith(ALIAS, [{ keys: [RELAYER, ALIAS, PRIVACY_CASH], program: PRIVACY_CASH, lamports: [0, 10_000_000], at: 1_000 + 7_200 }]), ALIAS)
    expect(verdict(wallet, soon, [], undefined)).toMatchObject({ level: 'yellow', text: expect.stringContaining('less than an hour apart') })
    expect(verdict(wallet, later, [], undefined).level).toBe('green')
  })

  it("finds a Cloak receipt that names only the private account's USDC account, turns yellow on the hop, and lists a tx naming both accounts once", async () => {
    const VAULT_AUTHORITY = address('Vote111111111111111111111111111111111111111')
    const mainUsdc = await ata(MAIN, USDC_MINT)
    const aliasUsdc = await ata(ALIAS, USDC_MINT)
    const deposit: Fake = { keys: [MAIN, mainUsdc, CLOAK], program: CLOAK, balances: [[MAIN, USDC_MINT, '10000000', '0'], [VAULT_AUTHORITY, USDC_MINT, '0', '10000000']], at: 1_000 }
    const receipt: Fake = { keys: [RELAYER, aliasUsdc, CLOAK], program: CLOAK, balances: [[VAULT_AUTHORITY, USDC_MINT, '10000000', '4550000'], [ALIAS, USDC_MINT, '0', '5000000']], at: 1_060 }
    const naming: Fake = { keys: [RELAYER, ALIAS, aliasUsdc, POOL_PROGRAM], program: POOL_PROGRAM, at: 1_200 }
    const listed: Address[] = []
    const wallet = await history(rpcWith(MAIN, [deposit]), MAIN)
    const account = await history(rpcWith(ALIAS, [naming, receipt], [], listed), ALIAS)
    expect(listed).toEqual([ALIAS, aliasUsdc])
    expect(account.txs.map((tx) => tx.signature)).toEqual(['sig0', 'sig1'])
    expect(summarize(account.txs[1]!)).toBe('Received $5.00 from Cloak')
    expect(verdict(wallet, account, [], undefined)).toMatchObject({ level: 'yellow', text: expect.stringContaining('a Cloak deposit on one side') })
    const viaPrivacyCash = await history(rpcWith(ALIAS, [{ ...receipt, keys: [RELAYER, aliasUsdc, PRIVACY_CASH], program: PRIVACY_CASH }]), ALIAS)
    expect(verdict(wallet, viaPrivacyCash, [], undefined).level).toBe('green')
  })

  it('turns yellow when a Nimbus deposit and a Nimbus receipt are under an hour apart, and only for the same rail', async () => {
    const VAULT = address('E3jzAVzHRSPPxRSbA3ckaiawY7vQA86MS6CoF7zSHaUQ')
    const aliasUsdc = await ata(ALIAS, USDC_MINT)
    const deposit: Fake = { keys: [MAIN, await ata(MAIN, USDC_MINT), NIMBUS], program: NIMBUS, balances: [[MAIN, USDC_MINT, '370500000', '0']], at: 1_000 }
    const receipt: Fake = { keys: [RELAYER, aliasUsdc, VAULT, NIMBUS], program: NIMBUS, balances: [[ALIAS, USDC_MINT, '0', '120000000']], at: 1_600 }
    const wallet = await history(rpcWith(MAIN, [deposit]), MAIN)
    const account = await history(rpcWith(ALIAS, [receipt]), ALIAS)
    expect(verdict(wallet, account, [], undefined)).toMatchObject({ level: 'yellow', text: expect.stringContaining('a Nimbus deposit on one side') })
    const viaCloak = await history(rpcWith(ALIAS, [{ ...receipt, keys: [RELAYER, aliasUsdc, CLOAK], program: CLOAK }]), ALIAS)
    expect(verdict(wallet, viaCloak, [], undefined).level).toBe('green')
  })

  it("names MagicBlock's deposit (its token program) and its payout (sent through its delegation program) as one rail, and turns yellow on the hop", async () => {
    const VAULT = address('EgUQeWLDL8QyduApWvAPZcEitcNKQKdnNuvLm16Db8Dy')
    const VALIDATOR = address('MTEWGuqxUpYZGFJQcp8tLN7x5v9BSeoFHYWQQ3n3xzo')
    const aliasUsdc = await ata(ALIAS, USDC_MINT)
    const deposit: Fake = { keys: [MAIN, await ata(MAIN, USDC_MINT), VAULT, MAGICBLOCK_TOKEN], program: MAGICBLOCK_TOKEN, balances: [[MAIN, USDC_MINT, '100100000', '0']], at: 1_000 }
    const payout: Fake = { keys: [VALIDATOR, aliasUsdc, VAULT, MAGICBLOCK_DELEGATION], program: MAGICBLOCK_DELEGATION, balances: [[ALIAS, USDC_MINT, '0', '50000000']], at: 1_900 }
    const wallet = await history(rpcWith(MAIN, [deposit]), MAIN)
    const account = await history(rpcWith(ALIAS, [payout]), ALIAS)
    expect(summarize(wallet.txs[0]!)).toBe('Deposited $100.10 into MagicBlock')
    expect(summarize(account.txs[0]!)).toBe('Received $50.00 from MagicBlock')
    expect(verdict(wallet, account, [], undefined)).toMatchObject({ level: 'yellow', text: expect.stringContaining('a MagicBlock deposit on one side') })
    const later = await history(rpcWith(ALIAS, [{ ...payout, at: 1_000 + 3_600 }]), ALIAS)
    expect(verdict(wallet, later, [], undefined).level).toBe('green')
  })

  it("calls the history incomplete when the private account's USDC account has more transactions than the cap", async () => {
    const aliasUsdc = await ata(ALIAS, USDC_MINT)
    const many = Array.from({ length: 301 }, (): Fake => ({ keys: [RELAYER, aliasUsdc, CLOAK], program: CLOAK }))
    const account = await history(rpcWith(ALIAS, many), ALIAS)
    expect(account.txs).toHaveLength(300)
    expect(account.complete).toBe(false)
  })

  it("reads the wallet back to an hour before the private account began, so a funding deposit just past the cap is not missed", async () => {
    const receipt: Fake = { keys: [RELAYER, ALIAS, PRIVACY_CASH], program: PRIVACY_CASH, lamports: [0, 10_000_000], at: 100_000 + 1_800 }
    const account = await history(rpcWith(ALIAS, [receipt]), ALIAS)
    const recent = Array.from({ length: 300 }, (_, i): Fake => ({ keys: [MAIN, POOL_PROGRAM], program: POOL_PROGRAM, at: 100_000 + 600 + 300 - i }))
    const deposit: Fake = { keys: [MAIN, PRIVACY_CASH], program: PRIVACY_CASH, lamports: [40_000_000, 0], at: 100_000 }
    const wallet = await history(rpcWith(MAIN, [...recent, deposit]), MAIN, walletSince(account))
    expect(wallet.complete).toBe(false)
    expect(verdict(wallet, account, [], undefined).level).toBe('yellow')
  })

  it('flags the timing hop in either direction, and treats a missing time as a gap', async () => {
    const account = await history(rpcWith(ALIAS, [{ keys: [ALIAS, PRIVACY_CASH], program: PRIVACY_CASH, lamports: [40_000_000, 0], at: 1_000 }]), ALIAS)
    const wallet = await history(rpcWith(MAIN, [{ keys: [RELAYER, MAIN, PRIVACY_CASH], program: PRIVACY_CASH, lamports: [0, 10_000_000], at: 1_100 }]), MAIN)
    expect(verdict(wallet, account, [], undefined).text).toContain('less than an hour apart')
    const undated: History = { txs: [{ ...wallet.txs[0]!, at: undefined }], complete: true, unreadable: 0 }
    expect(verdict(undated, clean, [], undefined)).toMatchObject({ level: 'yellow', text: expect.stringContaining('no time') })
  })

  it.each([
    [1_000, true, 'green'],
    [1_001, false, 'yellow'],
  ])('calls a capped wallet history complete only when it reaches back past the start (oldest checked at %i)', async (oldest, complete, level) => {
    const txs = Array.from({ length: 301 }, (_, i): Fake => ({ keys: [MAIN, POOL_PROGRAM], program: POOL_PROGRAM, at: i === 299 ? oldest : 5_000 - i }))
    const wallet = await history(rpcWith(MAIN, txs), MAIN, 1_000_500)
    expect(wallet.complete).toBe(complete)
    expect(verdict(wallet, clean, [], undefined).level).toBe(level)
  })

  it('says a failed transaction only paid its fee and keeps it out of the timing check', async () => {
    const wallet = await history(rpcWith(MAIN, [{ keys: [MAIN, PRIVACY_CASH], program: PRIVACY_CASH, lamports: [40_000_000, 39_995_000], at: 1_000, failed: true }]), MAIN)
    const account = await history(rpcWith(ALIAS, [{ keys: [RELAYER, ALIAS, PRIVACY_CASH], program: PRIVACY_CASH, lamports: [0, 10_000_000], at: 1_060 }]), ALIAS)
    expect(summarize(wallet.txs[0]!)).toBe('Failed transaction: only its fee was paid')
    expect(verdict(wallet, account, [], undefined).level).toBe('green')
  })

  it("adds liquidations from the pool account's history, still checks them for links, and counts each once", async () => {
    const POOL_ACCOUNT = address('7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU')
    const LIQUIDATOR = address('Vote111111111111111111111111111111111111111')
    const deposit: Fake = { sig: 'deposit', keys: [RELAYER, ALIAS, POOL_ACCOUNT, POOL_PROGRAM], program: POOL_PROGRAM, at: 2_000 }
    const liquidated: Fake = { sig: 'liquidated', keys: [LIQUIDATOR, POOL_ACCOUNT, POOL_PROGRAM], program: POOL_PROGRAM, at: 3_000, instruction: { tag: 'liquidate', liquidated: POOL_ACCOUNT } }
    const byMain: Fake = { sig: 'byMain', keys: [MAIN, POOL_ACCOUNT, POOL_PROGRAM], program: POOL_PROGRAM, at: 4_000, instruction: { tag: 'liquidate', liquidated: POOL_ACCOUNT } }
    const own = await history(rpcWith(ALIAS, [deposit]), ALIAS)
    const poolAccount = await poolAccountHistory(rpcWith(POOL_ACCOUNT, [byMain, liquidated, deposit]), POOL_ACCOUNT)
    const account = withLiquidations(own, poolAccount, POOL_ACCOUNT)
    expect(account.txs.map((tx) => summarize(tx))).toEqual([
      'Liquidated: another account reduced or closed its shhh pool position',
      'Liquidated: another account reduced or closed its shhh pool position',
      'Traded or updated its shhh pool account',
    ])
    expect(touching(account.txs, [MAIN])).toHaveLength(1)
    expect(withLiquidations(own, { ...poolAccount, complete: false }, POOL_ACCOUNT).complete).toBe(false)
  })

  it("asks the RPC for the pool account's own history only, never for a USDC account it doesn't have", async () => {
    const POOL_ACCOUNT = address('7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU')
    const asked: Address[] = []
    await poolAccountHistory(rpcWith(POOL_ACCOUNT, [{ keys: [RELAYER, POOL_ACCOUNT, POOL_PROGRAM], program: POOL_PROGRAM }], [], asked), POOL_ACCOUNT)
    expect(asked).toEqual([POOL_ACCOUNT])
  })

  it('never calls dust, a failed transaction or another pool instruction plus a transfer a liquidation', async () => {
    const POOL_ACCOUNT = address('7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU')
    const SYSTEM = address('11111111111111111111111111111111')
    const dust: Fake = { sig: 'dust', keys: [RELAYER, POOL_ACCOUNT, SYSTEM], program: SYSTEM, at: 3_000 }
    const failed: Fake = { sig: 'failed', keys: [RELAYER, POOL_ACCOUNT, POOL_PROGRAM], program: POOL_PROGRAM, at: 2_000, failed: true, instruction: { tag: 'liquidate', liquidated: POOL_ACCOUNT } }
    const spoof: Fake = { sig: 'spoof', keys: [RELAYER, POOL_ACCOUNT, POOL_PROGRAM], program: POOL_PROGRAM, at: 1_000, instruction: { tag: 'reconcile' } }
    const OTHER_ACCOUNT = address('SysvarRent111111111111111111111111111111111')
    const someoneElse: Fake = { sig: 'someoneElse', keys: [RELAYER, POOL_ACCOUNT, OTHER_ACCOUNT, POOL_PROGRAM], program: POOL_PROGRAM, at: 500, instruction: { tag: 'liquidate', liquidated: OTHER_ACCOUNT } }
    const account = withLiquidations(clean, await poolAccountHistory(rpcWith(POOL_ACCOUNT, [dust, failed, spoof, someoneElse]), POOL_ACCOUNT), POOL_ACCOUNT)
    expect(account.txs.map((tx) => summarize(tx))).toEqual([
      'Other transaction touching its shhh pool account',
      'Failed transaction touching its shhh pool account',
      'Other transaction touching its shhh pool account',
      'Other transaction touching its shhh pool account',
    ])
  })

  it('never shows green when a transaction could not be read', async () => {
    const account = await history(rpcWith(ALIAS, [{ keys: [ALIAS], program: POOL_PROGRAM, missing: true }]), ALIAS)
    expect(account.unreadable).toBe(1)
    expect(verdict(clean, account, [], undefined)).toMatchObject({ level: 'yellow', text: expect.stringContaining('1 transaction could not be read') })
  })

  it('shows red for a link even when the rest of the check was incomplete, and green only for a full clean check', () => {
    expect(verdict({ ...clean, complete: false }, clean, ['sigLinking1234'], undefined)).toMatchObject({ level: 'red', text: expect.stringContaining('1 transaction contains both') })
    expect(verdict(clean, clean, [], undefined).level).toBe('green')
  })

  it('calls clean histories red when one RPC provider serves both sides, with the reason before the on-chain result', () => {
    expect(verdict(clean, clean, [], 'One provider sees both.')).toEqual({
      level: 'red',
      text: `One provider sees both. On-chain: No transaction contains both your wallet and your private account, checked back to your private account's first transaction.`,
    })
    expect(verdict({ ...clean, complete: false }, clean, [], 'One provider sees both.')).toMatchObject({ level: 'red', text: expect.stringContaining('On-chain: No link in what we read') })
    expect(verdict(clean, clean, ['sigLinking1234'], 'One provider sees both.').text).toMatch(/^1 transaction contains both/)
  })

  it("counts every USDC account the owner holds and no one else's, and names a pool withdrawal paid straight to another wallet", async () => {
    const { txs } = await history(
      rpcWith(ALIAS, [
        { keys: [RELAYER, ALIAS, PRIVACY_CASH], program: PRIVACY_CASH, balances: [[RELAYER, USDC_MINT, '900000000', '0'], [ALIAS, USDC_MINT, '0', '300000000'], [ALIAS, USDC_MINT, '0', '100000000']] },
        { keys: [RELAYER, ALIAS, POOL_PROGRAM], program: POOL_PROGRAM, balances: [[FRESH, USDC_MINT, '0', '250000000'], [RELAYER, USDC_MINT, '250000000', '0']] },
      ]),
      ALIAS,
    )
    expect(summarize(txs[0]!)).toBe('Received $400.00 from Privacy Cash')
    expect(summarize(txs[1]!)).toBe(`Withdrew $250.00 from the shhh pool straight to 4Nd1…DB4T, linking the two`)
  })

  it.each<[string, Partial<SeenTx>, string]>([
    ['the wallet deposit', { programs: [PRIVACY_CASH], usdc: -1_000_000_000n }, 'Deposited $1,000.00 into Privacy Cash'],
    ['SOL gas arriving', { programs: [PRIVACY_CASH], lamports: 10_000_000n }, 'Received 0.01 SOL from Privacy Cash'],
    ['the wallet SOL deposit', { programs: [PRIVACY_CASH], lamports: -30_005_000n }, 'Deposited 0.030005 SOL into Privacy Cash'],
    ['a rail call that moved nothing for this side', { programs: [PRIVACY_CASH] }, 'Used Privacy Cash'],
    ['a Cloak deposit', { programs: [CLOAK], usdc: -10_000_000n }, 'Deposited $10.00 into Cloak'],
    ['a Cloak withdrawal arriving', { programs: [CLOAK], usdc: 9_500_000n }, 'Received $9.50 from Cloak'],
    ['a Nimbus deposit', { programs: [NIMBUS], usdc: -370_500_000n }, 'Deposited $370.50 into Nimbus'],
    ['a Nimbus withdrawal arriving', { programs: [NIMBUS], usdc: 120_000_000n }, 'Received $120.00 from Nimbus'],
    ['a Nimbus registration', { programs: [NIMBUS] }, 'Used Nimbus'],
    ['a pool deposit', { programs: [POOL_PROGRAM], usdc: -400_000_000n }, 'Deposited $400.00 into the shhh pool'],
    ['a pool withdrawal', { programs: [POOL_PROGRAM], usdc: 380_000_000n }, 'Withdrew $380.00 from the shhh pool'],
    ['a trade', { programs: [POOL_PROGRAM] }, 'Traded or updated its shhh pool account'],
  ])('describes %s in the direction the chain shows', (_, fields, line) => {
    expect(summarize({ signature: 's', at: 0, keys: [], owners: [], programs: [], usdc: 0n, lamports: 0n, paidOut: undefined, failed: false, liquidates: [], liquidation: false, touchesPoolAccount: false, ...fields })).toBe(line)
  })

  it('names exactly the five rail programs, each after its rail', () => {
    const named = Object.values(RAIL_META).flatMap(({ name, programs }) => programs.map((program) => [program, name] as const))
    expect(new Map(named)).toEqual(
      new Map<Address, string>([
        [PRIVACY_CASH, 'Privacy Cash'],
        [CLOAK, 'Cloak'],
        [NIMBUS, 'Nimbus'],
        [MAGICBLOCK_TOKEN, 'MagicBlock'],
        [MAGICBLOCK_DELEGATION, 'MagicBlock'],
      ]),
    )
  })
})
