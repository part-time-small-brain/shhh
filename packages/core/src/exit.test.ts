import { type Address, address, generateKeyPairSigner, getAddressEncoder } from '@solana/kit'
import { describe, expect, it } from 'vitest'
import { exitRefusal, usdcAccountRefusal } from './exit.ts'
import { TOKEN_PROGRAM, USDC_MINT, walletLinks } from './guard.ts'

const main = address('97rSMQUukMDjA7PYErccyx7ZxbHvSDaeXp2ig5BwSrTf')
const alias = address('9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM')
const funder = address('CFupopDymBDnia6zh8vRxY6oKJp8WPaKahv4ooFebyEw')
const sponsor = address('4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T')
const predictions = address('FVCaJBDHxoVU7ysyMBXERBbExxcvd4tVt5dyfJpUYyhN')
const fresh = address('So11111111111111111111111111111111111111112')
const links = { main, alias, otherAlias: predictions, mainFunder: funder, seen: [sponsor] }

describe('exit destination', () => {
  it('refuses the main wallet, its funder, either alias and session addresses, as wallets or as their USDC accounts', async () => {
    for (const [owner, reason] of [
      [main, 'main wallet'],
      [funder, 'funded your main wallet'],
      [alias, 'your private account'],
      [predictions, 'other private account'],
      [sponsor, 'this session'],
    ] as const) {
      for (const destination of await walletLinks(owner)) expect(await exitRefusal(destination, links)).toContain(reason)
    }
  })

  it("refuses a destination on OFAC's sanctions list even when nothing in the session links it", async () => {
    const sanctioned = address('FuCC7GoYwt5TsNTjWL23Xx9UKCvC18chjMEFPL3vJDCC')
    expect(await exitRefusal(sanctioned, { main, alias, seen: [] })).toContain("OFAC's sanctions list")
  })

  it('allows a fresh wallet and works without a known funder', async () => {
    expect(await exitRefusal(fresh, links)).toBeUndefined()
    expect(await exitRefusal(funder, { main, alias, seen: [] })).toBeUndefined()
  })
})

describe('exit USDC account', () => {
  const SYSTEM = address('11111111111111111111111111111111')
  const token = (mint: Address, owner: Address, state = 1) => {
    const data = new Uint8Array(165)
    data.set(getAddressEncoder().encode(mint), 0)
    data.set(getAddressEncoder().encode(owner), 32)
    data[108] = state
    return { owner: TOKEN_PROGRAM, data }
  }
  const wallet = async () => (await generateKeyPairSigner()).address

  it('accepts a wallet whose own USDC account is initialized', async () => {
    const destination = await wallet()
    const accounts = { wallet: { owner: SYSTEM, data: new Uint8Array() }, usdc: token(USDC_MINT, destination) }
    expect(usdcAccountRefusal(destination, accounts)).toBeUndefined()
    expect(usdcAccountRefusal(destination, { ...accounts, wallet: null })).toBeUndefined()
  })

  it('tells the user to paste the wallet when they pasted its USDC account', async () => {
    const [, usdcAccount] = await walletLinks(await wallet())
    const refusal = usdcAccountRefusal(usdcAccount!, { wallet: token(USDC_MINT, await wallet()), usdc: null })
    expect(refusal).toContain('paste the wallet address')
  })

  it('refuses an off-curve destination even when it has a working USDC account', async () => {
    const [, pda] = await walletLinks(await wallet())
    expect(usdcAccountRefusal(pda!, { wallet: null, usdc: token(USDC_MINT, pda!) })).toContain('cannot be recovered')
  })

  it('lets a relayer create a missing USDC account but still refuses token accounts, program accounts and bad USDC accounts', async () => {
    const destination = await wallet()
    expect(usdcAccountRefusal(destination, { wallet: null, usdc: null }, true)).toBeUndefined()
    const [, usdcAccount] = await walletLinks(destination)
    expect(usdcAccountRefusal(usdcAccount!, { wallet: null, usdc: null }, true)).toContain('cannot be recovered')
    expect(usdcAccountRefusal(destination, { wallet: token(USDC_MINT, await wallet()), usdc: null }, true)).toContain('paste the wallet address')
    expect(usdcAccountRefusal(destination, { wallet: null, usdc: token(USDC_MINT, destination, 2) }, true)).toContain('frozen')
    expect(usdcAccountRefusal(destination, { wallet: null, usdc: { ...token(USDC_MINT, destination), owner: SYSTEM } }, true)).toContain('no USDC account')
  })

  it("refuses a USDC account that is missing, frozen, uninitialized, not the wallet's own or another mint", async () => {
    const destination = await wallet()
    for (const usdc of [
      null,
      { ...token(USDC_MINT, destination), owner: SYSTEM },
      token(USDC_MINT, destination, 2),
      token(USDC_MINT, destination, 0),
      token(USDC_MINT, await wallet()),
      token(SYSTEM, destination),
      { owner: TOKEN_PROGRAM, data: token(USDC_MINT, destination).data.subarray(0, 108) },
    ]) {
      expect(usdcAccountRefusal(destination, { wallet: null, usdc })).toBeDefined()
    }
  })
})
