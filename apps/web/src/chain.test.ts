import { AddressLookupTableAccount, Keypair } from '@solana/web3.js'
import { describe, expect, it, vi } from 'vitest'

vi.mock('./config.ts', () => ({ ALIAS_RPC_URL: 'https://alias.example', SERVER_URL: 'https://server.example' }))
const { lookupTableAddresses } = await import('./chain.ts')

describe('lookupTableAddresses', () => {
  it('reads the same addresses as the lookup table program layout web3.js decodes', () => {
    const addresses = Array.from({ length: 3 }, () => Keypair.generate().publicKey)
    const data = new Uint8Array(56 + 32 * addresses.length)
    new DataView(data.buffer).setUint32(0, 1, true)
    addresses.forEach((key, i) => data.set(key.toBytes(), 56 + 32 * i))
    const reference = AddressLookupTableAccount.deserialize(data).addresses.map((key) => key.toBase58())
    expect(lookupTableAddresses(data)).toEqual(reference)
  })
})
