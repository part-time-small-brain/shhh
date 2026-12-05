import { describe, expect, it } from 'vitest'
import { blockedRegion } from './geofence.ts'
import { screen } from './screen.ts'

const WALLET = '97rSMQUukMDjA7PYErccyx7ZxbHvSDaeXp2ig5BwSrTf'
const answering = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as typeof fetch

describe('screen', () => {
  it('clears only a wallet every list was checked for and found clean', async () => {
    const asked: string[] = []
    const fetcher = (async (url: string, init: RequestInit) => {
      asked.push(`${url} ${new Headers(init.headers).get('authorization')}`)
      return new Response(JSON.stringify({ lists_checked: true, is_sanctioned: false, is_token_blacklisted: false }))
    }) as typeof fetch
    expect(await screen(WALLET, 'key', fetcher)).toBe('clear')
    expect(asked).toEqual([`https://api.range.org/v1/risk/sanctions/${WALLET}?network=solana Bearer key`])
  })

  it.each([
    ['sanctioned', { lists_checked: true, is_sanctioned: true }, 'blocked'],
    ['on a token blacklist', { lists_checked: true, is_sanctioned: false, is_token_blacklisted: true }, 'blocked'],
    ['not checked against every list', { lists_checked: false, is_sanctioned: false }, 'unknown'],
    ['of unknown status', { lists_checked: true, is_sanctioned: null }, 'unknown'],
    ['with no blacklist answer', { lists_checked: true, is_sanctioned: false }, 'unknown'],
    ['with a null blacklist answer', { lists_checked: true, is_sanctioned: false, is_token_blacklisted: null }, 'unknown'],
    ['answered with no fields', {}, 'unknown'],
  ])('fails closed for a wallet %s', async (_, body, verdict) => {
    expect(await screen(WALLET, 'key', answering(200, body))).toBe(verdict)
  })

  it('fails closed on an error status, a network error or a malformed body', async () => {
    expect(await screen(WALLET, 'key', answering(429, {}))).toBe('unknown')
    expect(await screen(WALLET, 'key', (async () => Promise.reject(new Error('down'))) as typeof fetch)).toBe('unknown')
    expect(await screen(WALLET, 'key', (async () => new Response('<html>')) as typeof fetch)).toBe('unknown')
  })

  it('never puts a non-address into the request path', async () => {
    let called = false
    const fetcher = (async () => {
      called = true
      return new Response('{}')
    }) as typeof fetch
    expect(await screen('../v1/workspace/usage', 'key', fetcher)).toBe('unknown')
    expect(called).toBe(false)
  })
})

describe('blockedRegion', () => {
  it.each(['US', 'ca', ' GB ', 'IR', 'KP', 'XX', 'T1', '', undefined, 'FR, US', ['FR', 'US'], 'DEU'])('blocks %j', (country) => {
    expect(blockedRegion(country)).toBe(true)
  })

  it.each(['DE', 'in', 'SG', ['FR']])('allows %j', (country) => {
    expect(blockedRegion(country)).toBe(false)
  })
})
