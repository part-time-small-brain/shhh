import { describe, expect, it, vi } from 'vitest'
import { candleReader } from './candles.ts'

const CANDLE = { time: 1, open: 2, high: 4, low: 1, close: 3 }
const answers = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status }))

describe('candleReader', () => {
  it('asks upstream once per 30 s however many visitors look, and never for a symbol it does not list', async () => {
    const request = answers([{ ...CANDLE, volume: 9 }])
    let time = 0
    const candles = candleReader(request, () => time)
    expect(await Promise.all([candles('SOL'), candles('SOL')])).toEqual([[CANDLE], [CANDLE]])
    expect(request).toHaveBeenCalledTimes(1)
    time = 30_000
    await candles('SOL')
    expect(request).toHaveBeenCalledTimes(2)
    expect(candles('../exchange')).toBeUndefined()
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('asks again right after a failure instead of serving it for 30 s', async () => {
    const request = vi.fn(async () => new Response(JSON.stringify([CANDLE]))).mockRejectedValueOnce(new Error('down'))
    const candles = candleReader(request, () => 0)
    await expect(candles('SOL')).rejects.toThrow('down')
    expect(await candles('SOL')).toEqual([CANDLE])
  })

  it.each([
    ['an error status', answers([CANDLE], 500)],
    ['another shape', answers([{ ...CANDLE, high: 'x' }])],
  ])('rejects %s instead of drawing it', async (_, request) => {
    await expect(candleReader(request)('BTC')).rejects.toThrow('candles unavailable')
  })
})
