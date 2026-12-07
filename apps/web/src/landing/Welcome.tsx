import { type ReactNode, useEffect, useRef } from 'react'
import { ease, NARROW } from './draw.ts'
import { drawOpening, drawPortrait, followPointer, loadPortrait, type Portrait } from './portrait.ts'
import './welcome.css'

const ZOOM_MS = 1_500
const PORTRAIT_WAIT_MS = 1_200

type Props = { dark: boolean; startsInside: boolean; goesInside: boolean; onInside: () => void; children?: ReactNode }

export function Welcome({ dark, startsInside, goesInside, onInside, children }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const words = useRef<HTMLDivElement>(null)
  const now = useRef({ dark, goesInside, onInside })
  now.current = { dark, goesInside, onInside }

  useEffect(() => {
    const c = canvas.current!.getContext('2d')!
    const still = window.matchMedia('(prefers-reduced-motion: reduce)')
    const narrow = window.matchMedia(NARROW)
    const sizeNow = () => ({
      width: canvas.current!.clientWidth,
      height: canvas.current!.clientHeight,
      narrow: narrow.matches,
      ...(words.current && { text: words.current.offsetHeight }),
    })
    const pointer = followPointer(sizeNow)
    const startedAt = performance.now()
    let portrait: Portrait | undefined
    let depth = startsInside ? 1 : 0
    let last = startedAt
    let drawn = ''
    let frame = 0

    function draw(time: number) {
      if (!canvas.current) return
      frame = requestAnimationFrame(draw)
      const { dark: isDark, goesInside: inward, onInside: arrived } = now.current
      const waiting = !portrait && !still.matches && time - startedAt < PORTRAIT_WAIT_MS
      const step = still.matches || !portrait ? 1 : Math.min(50, time - last) / ZOOM_MS
      last = time
      if (!waiting) depth = inward ? Math.min(1, depth + step) : Math.max(0, depth - step)
      if (inward && depth === 1) {
        cancelAnimationFrame(frame)
        arrived()
        return
      }
      const size = sizeNow()
      const { width, height } = size
      const ratio = Math.min(2, window.devicePixelRatio)
      const light = pointer.light()
      const view = [width, height, size.text, ratio, depth, isDark, portrait !== undefined, light.x.toFixed(3), light.y.toFixed(3)].join()
      if (!width || !height || view === drawn) return
      drawn = view
      canvas.current.width = Math.round(width * ratio)
      canvas.current.height = Math.round(height * ratio)
      if (depth === 1) return
      drawPortrait(c, portrait, { size, ratio, zoom: ease(0, 0.75, depth), light, dark: isDark })
      if (depth < 0.5) return
      c.setTransform(ratio, 0, 0, ratio, 0, 0)
      c.globalCompositeOperation = 'destination-out'
      drawOpening(c, width, height, ease(0.5, 1, depth))
      c.fill()
      c.globalCompositeOperation = 'source-over'
    }

    frame = requestAnimationFrame(draw)
    loadPortrait().then(
      (loaded) => {
        portrait = loaded
      },
      () => {},
    )
    return () => {
      cancelAnimationFrame(frame)
      pointer.stop()
    }
  }, [])

  return (
    <div className={goesInside ? 'welcome inward' : 'welcome'}>
      <div className="face">
        <canvas ref={canvas} aria-hidden="true" />
        {children && (
          <div className="words" ref={words} inert={goesInside}>
            {children}
          </div>
        )}
      </div>
    </div>
  )
}
