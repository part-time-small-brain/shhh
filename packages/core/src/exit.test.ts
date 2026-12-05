import { address } from '@solana/kit'
import { describe, expect, it } from 'vitest'
import { exitRefusal } from './exit.ts'
import { walletLinks } from './guard.ts'

const main = address('97rSMQUukMDjA7PYErccyx7ZxbHvSDaeXp2ig5BwSrTf')
const alias = address('9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM')
const funder = address('CFupopDymBDnia6zh8vRxY6oKJp8WPaKahv4ooFebyEw')
const sponsor = address('4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T')
const fresh = address('So11111111111111111111111111111111111111112')
const links = { main, alias, mainFunder: funder, seen: [sponsor] }

describe('exit destination', () => {
  it('refuses the main wallet, its funder, the alias and session addresses, as wallets or as their USDC accounts', async () => {
    for (const [owner, reason] of [
      [main, 'main wallet'],
      [funder, 'funded your main wallet'],
      [alias, 'private account'],
      [sponsor, 'this session'],
    ] as const) {
      for (const destination of await walletLinks(owner)) expect(await exitRefusal(destination, links)).toContain(reason)
    }
  })

  it('allows a fresh wallet and works without a known funder', async () => {
    expect(await exitRefusal(fresh, links)).toBeUndefined()
    expect(await exitRefusal(funder, { main, alias, seen: [] })).toBeUndefined()
  })
})
