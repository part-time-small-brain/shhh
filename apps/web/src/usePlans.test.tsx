import type { RailTerms } from '@shhh/core'
import { type Journal, planHash } from '@shhh/rails'
import { type Address, address } from '@solana/kit'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const OWNER = address('97rSMQUukMDjA7PYErccyx7ZxbHvSDaeXp2ig5BwSrTf')
const ALIAS = address('9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM')
const USDC = 1_000_000n
const fees = { now: 400_000n }
const terms = vi.fn(async (): Promise<RailTerms> => ({ minWithdrawal: 0n, fee: () => fees.now }))
vi.mock('./config.ts', () => ({ SERVER_URL: 'https://server.example', ALIAS_RPC_URL: 'https://alias.example' }))
vi.mock('./rails.ts', () => ({ RAILS: { 'privacy-cash': { name: 'Privacy Cash', terms } } }))
const { usePlans } = await import('./usePlans.ts')

const usdcAccount = Buffer.alloc(165)
usdcAccount.writeBigUInt64LE(100n * USDC, 64)
const ownerRpc = { getMultipleAccountsInfo: async () => [{ lamports: 1e9 }, { data: usdcAccount }] }
const recipientRpc = {}
const journal = { resume: async () => [], add: vi.fn(async () => {}), remove: async () => {}, run: vi.fn(async () => {}) }
const open = vi.fn()

function flow(to: Address = ALIAS, prepare?: (deposit: bigint) => Promise<void>) {
  let captured: ReturnType<typeof usePlans> | undefined
  function Capture() {
    captured = usePlans(Promise.resolve(journal) as never, { token: 'USDC', owner: { address: OWNER, rpc: ownerRpc as never }, recipient: recipientRpc as never, sharedRpc: undefined, to, open, prepare })
    return null
  }
  renderToStaticMarkup(<Capture />)
  return captured!
}

const plan = { id: 'p', rail: 'privacy-cash' as const, deposit: 40n * USDC, chunks: [{ amount: 30n * USDC, atMs: 0 }], terms: { minWithdrawal: 0n, fee: () => 400_000n } }

describe('starting a plan', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    fees.now = 400_000n
    open.mockResolvedValue({ deposit: vi.fn(), terms, balance: async () => 0n })
  })

  it('asks for no signature and records nothing when a fee rose since the quote', async () => {
    fees.now = 400_001n
    await flow().start(plan)
    expect(open).not.toHaveBeenCalled()
    expect(journal.add).not.toHaveBeenCalled()
  })

  it('takes money out of the pool only once the fees still hold, and records nothing when that fails', async () => {
    const prepare = vi.fn(async () => Promise.reject(new Error('InsufficientMargin')))
    fees.now = 400_001n
    await flow(ALIAS, prepare).start(plan)
    expect(prepare).not.toHaveBeenCalled()
    fees.now = 400_000n
    await flow(ALIAS, prepare).start(plan)
    expect(prepare).toHaveBeenCalledWith(plan.deposit, plan.rail, expect.any(Function))
    expect(open).not.toHaveBeenCalled()
    expect(journal.add).not.toHaveBeenCalled()
  })

  it('records nothing when the wallet refuses to open the rail', async () => {
    open.mockRejectedValue(new Error('user rejected'))
    await flow().start(plan)
    expect(journal.add).not.toHaveBeenCalled()
    expect(journal.run).not.toHaveBeenCalled()
  })

  it("re-reads the fees on the depositor's RPC, never the recipient's, then records the plan before depositing", async () => {
    await flow().start(plan)
    expect(terms.mock.calls[0]).toEqual([ownerRpc, 'USDC'])
    expect(journal.add.mock.invocationCallOrder[0]).toBeLessThan(journal.run.mock.invocationCallOrder[0]!)
  })

  it.each([true, false])('tells the rail whether the journal has run this deposit before (first try: %s)', async (firstTry) => {
    const deposit = vi.fn()
    open.mockResolvedValue({ deposit, terms, balance: async () => 0n })
    const run: Journal['run'] = async (_id, _claim, send) => void (await send(async () => {}, firstTry))
    journal.run.mockImplementationOnce(run as never)
    await flow().start(plan)
    expect(deposit).toHaveBeenCalledWith(plan.deposit, expect.any(Function), expect.anything(), firstTry)
  })

  it('records the account every plan pays, exits included, so a reload cannot redirect it', async () => {
    await flow(address('EXntTHNmsPq6PU24cMxgo4CzcAwxWA9VP4gpdpKbUDVk')).start(plan)
    const [[ops]] = journal.add.mock.calls as unknown as [[{ action: { toHash?: string } }[]]]
    expect(ops[0]!.action.toHash).toBe(await planHash('p', 'EXntTHNmsPq6PU24cMxgo4CzcAwxWA9VP4gpdpKbUDVk'))
  })

  it('deposits into a plan only while it still pays the account it was started for, and into older plans that recorded none', async () => {
    const other = address('EXntTHNmsPq6PU24cMxgo4CzcAwxWA9VP4gpdpKbUDVk')
    const toHash = await planHash('p', ALIAS)
    const resume = vi.spyOn(journal, 'resume').mockResolvedValue([{ id: 'p:deposit', atMs: 0, action: { kind: 'deposit', plan: 'p', toHash }, state: 'planned' }] as never)
    await flow(other).start(plan)
    expect(journal.run).not.toHaveBeenCalled()
    await flow(ALIAS).start(plan)
    expect(journal.run).toHaveBeenCalledOnce()
    resume.mockResolvedValue([{ id: 'p:deposit', atMs: 0, action: { kind: 'deposit', plan: 'p' }, state: 'planned' }] as never)
    await flow(ALIAS).start(plan)
    expect(journal.run).toHaveBeenCalledTimes(2)
    resume.mockRestore()
  })
})
