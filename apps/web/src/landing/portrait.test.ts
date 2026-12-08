import { afterEach, describe, expect, it, vi } from 'vitest'
import { followPointer } from './portrait.ts'

afterEach(() => vi.unstubAllGlobals())

describe('followPointer', () => {
  it('hands the light to the portrait that takes over, so it does not jump when the zoom starts', () => {
    const moves: ((event: object) => void)[] = []
    const listen = { addEventListener: (type: string, listener: (event: object) => void) => type === 'pointermove' && moves.push(listener), removeEventListener() {} }
    vi.stubGlobal('window', listen)
    vi.stubGlobal('document', { documentElement: listen })
    const size = () => ({ width: 1440, height: 900, narrow: false })
    const landing = followPointer(size)
    moves[0]!({ pointerType: 'mouse', clientX: 200, clientY: 620 })
    const frames = Array.from({ length: 40 }, () => landing.light())
    const last = frames.at(-1)!
    expect(last.x).not.toBeCloseTo(frames[0]!.x, 1)
    const first = followPointer(size).light()
    expect(Math.hypot(first.x - last.x, first.y - last.y)).toBeLessThan(0.02)
  })
})
