import { prerender } from 'react-dom/static'
import { describe, expect, it, vi } from 'vitest'

vi.mock('./Fund.tsx', () => ({
  Fund: ({ account, locked, closed }: { account: { name: string }; locked?: unknown; closed?: string }) => <i data-fund={account.name} data-locked={locked ? 'yes' : 'no'} data-closed={closed ?? ''} />,
}))
vi.mock('./Exit.tsx', () => ({ Exit: ({ account }: { account: { name: string } }) => <i data-exit={account.name} /> }))
vi.mock('./DirectExit.tsx', () => ({ DirectExit: () => <i data-direct /> }))
vi.mock('./PoolMove.tsx', () => ({ PoolIn: () => <i data-in />, PoolOut: () => <i data-out />, useAutoDeposit: () => {} }))
vi.mock('./Swap.tsx', () => ({ Swap: () => <i data-swap /> }))
vi.mock('./PredictionsTerms.tsx', () => ({ PredictionsTerms: () => <i data-terms /> }))
vi.mock('./usePool.ts', () => ({ depositRoom: () => 0n }))
vi.mock('./plans.ts', () => ({ refreshEvery: () => () => {} }))
vi.mock('./world.ts', () => ({ holdings: async () => undefined }))
const { Portfolio } = await import('./Portfolio.tsx')

const SPONSOR = '11111111111111111111111111111111'
const account = (name: string) => ({ name, signer: { address: name }, other: '' })
const session = { main: { address: 'main' }, funder: undefined, accounts: { trading: account('trading'), predictions: account('predictions') } }

async function html(props: { account: 'trading' | 'predictions'; action: 'deposit' | 'withdraw' | 'move'; sponsor?: string | undefined; allowed?: boolean; live?: boolean; reachable?: boolean; blocked?: boolean }) {
  const { prelude } = await prerender(
    <Portfolio
      session={session as never}
      pool={{ live: props.live ? { pool: { paused: false }, user: null, aliasUsdc: 0n } : undefined, reachable: props.reachable ?? false, pollError: undefined, blocked: props.blocked ?? false } as never}
      visible
      account={props.account}
      onAccount={() => {}}
      action={props.action}
      onAction={() => {}}
      predictions={{ sponsor: props.sponsor as never, blocked: false, allowed: props.allowed ?? false, onAllow: () => {} }}
      onFunding={() => {}}
    />,
  )
  return new Response(prelude).text()
}

describe('Portfolio', () => {
  it("keeps both accounts' funding mounted on any tab, since unmounting one stops its withdrawals", async () => {
    const page = await html({ account: 'trading', action: 'withdraw', sponsor: SPONSOR, allowed: true })
    expect(page).toContain('data-fund="trading"')
    expect(page).toContain('data-fund="predictions"')
    expect(page).toContain('data-exit="trading"')
  })

  it("loads the predictions account's withdraw only once that account is picked", async () => {
    expect(await html({ account: 'trading', action: 'withdraw', sponsor: SPONSOR, allowed: true })).not.toContain('data-exit="predictions"')
  })

  it('locks predictions funding and the swap until the terms are confirmed, and while predictions are off', async () => {
    for (const sponsor of [SPONSOR, undefined]) {
      const page = await html({ account: 'predictions', action: 'move', sponsor })
      expect(page).toContain('data-fund="predictions" data-locked="yes"')
      expect(page).not.toContain('data-swap')
    }
    expect(await html({ account: 'trading', action: 'deposit' })).toContain('data-fund="trading" data-locked="no"')
    expect(await html({ account: 'predictions', action: 'move', sponsor: SPONSOR, allowed: true })).toContain('data-swap')
  })

  it('has no Pool tab, and shows the direct exit only once the pool can be read', async () => {
    const closed = await html({ account: 'trading', action: 'withdraw' })
    expect(closed).not.toContain('data-direct')
    const open = await html({ account: 'trading', action: 'withdraw', live: true })
    expect(open).not.toContain('>Pool<')
    expect(open).toContain('data-out')
    expect(open).toContain('data-direct')
    expect(await html({ account: 'trading', action: 'move' })).toContain('aria-selected="true">Deposit<')
  })

  it('holds trading deposits until the region check answers, then lets them through even if the pool is not readable, except where trading is blocked', async () => {
    expect(await html({ account: 'trading', action: 'deposit' })).toContain('data-fund="trading" data-locked="no" data-closed="Loading…"')
    expect(await html({ account: 'trading', action: 'deposit', reachable: true })).toContain('data-fund="trading" data-locked="no" data-closed=""')
    expect(await html({ account: 'trading', action: 'deposit', reachable: true, blocked: true })).toContain('data-closed="Trading isn&#x27;t available where you are."')
  })
})
