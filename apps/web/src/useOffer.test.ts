import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('./world.ts', () => ({ ensureSetUp: async () => {} }))
const { keepPriced, OFFER_MS } = await import('./useOffer.ts')

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('asks once typing stops, and never shows a price for an amount that has since changed', async () => {
  const load = vi.fn(async () => 'offer' as never)
  const show = vi.fn()
  keepPriced(load, show)()
  let answer = (_: never) => {}
  const stop = keepPriced(() => new Promise((resolve) => (answer = resolve)), show)
  await vi.advanceTimersByTimeAsync(600)
  stop()
  answer('late' as never)
  await vi.advanceTimersByTimeAsync(OFFER_MS)
  expect(load).not.toHaveBeenCalled()
  expect(show).not.toHaveBeenCalled()
})

it('takes an old price away before asking for the next, and waits while the tab is hidden', async () => {
  const page = { hidden: true }
  vi.stubGlobal('document', page)
  const load = vi.fn(async () => 'offer' as never)
  const shown: object[] = []
  const stop = keepPriced(load, (priced) => shown.push(priced))
  await vi.advanceTimersByTimeAsync(600)
  expect(shown).toEqual([{ offer: 'offer' }])
  await vi.advanceTimersByTimeAsync(OFFER_MS + 10_000)
  expect(shown.at(-1)).toEqual({})
  expect(load).toHaveBeenCalledTimes(1)
  page.hidden = false
  await vi.advanceTimersByTimeAsync(1_000)
  expect(shown.at(-1)).toEqual({ offer: 'offer' })
  stop()
})

it('stops at a failure instead of asking again and again', async () => {
  const load = vi.fn(async () => Promise.reject(new Error('this order is too small')))
  const show = vi.fn()
  keepPriced(load, show)
  await vi.advanceTimersByTimeAsync(5 * OFFER_MS)
  expect(load).toHaveBeenCalledTimes(1)
  expect(show).toHaveBeenCalledWith({ error: 'this order is too small' })
})
