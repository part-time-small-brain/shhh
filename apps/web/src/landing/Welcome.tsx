import { type ReactNode, useEffect, useRef } from 'react'
import { ease, NARROW } from './draw.ts'
import { drawOpening, drawPortrait, followPointer, loadPortrait, type Portrait } from './portrait.ts'
import './welcome.css'

const ENTER_MS = 1_700

export function Welcome({ dark, onEntered, children }: { dark: boolean; onEntered?: (() => void) | undefined; children?: ReactNode }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const text = useRef<HTMLDivElement>(null)
  const now = useRef({ dark, onEntered })
  now.current = { dark, onEntered }

  useEffect(() => {
    const c = canvas.current!.getContext('2d')!
    const still = window.matchMedia('(prefers-reduced-motion: reduce)')
    const narrow = window.matchMedia(NARROW)
    const sizeNow = () => ({ width: canvas.current!.clientWidth, height: canvas.current!.clientHeight, narrow: narrow.matches, text: text.current!.offsetHeight })
    const pointer = followPointer(sizeNow)
    let portrait: Portrait | undefined
    let drawn = ''
    let frame = 0
    let enteredAt = 0

    function draw(time: number) {
      if (!canvas.current) return
      frame = requestAnimationFrame(draw)
      const { dark: isDark, onEntered: entered } = now.current
      if (entered && !enteredAt) enteredAt = time
      const progress = entered ? Math.min(1, (time - enteredAt) / ENTER_MS) : 0
      if (entered && (progress === 1 || still.matches || !portrait)) {
        cancelAnimationFrame(frame)
        entered()
        return
      }
      const size = sizeNow()
      const { width, height } = size
      const ratio = Math.min(2, window.devicePixelRatio)
      const light = pointer.light()
      const view = [width, height, size.text, ratio, progress, isDark, portrait !== undefined, light.x.toFixed(3), light.y.toFixed(3)].join()
      if (!width || !height || view === drawn) return
      drawn = view
      canvas.current!.width = Math.round(width * ratio)
      canvas.current!.height = Math.round(height * ratio)
      drawPortrait(c, portrait, { size, ratio, zoom: ease(0, 0.75, progress), light, dark: isDark })
      if (progress < 0.5) return
      c.setTransform(ratio, 0, 0, ratio, 0, 0)
      c.globalCompositeOperation = 'destination-out'
      drawOpening(c, width, height, ease(0.5, 1, progress))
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
    <div className={onEntered ? 'welcome entering' : 'welcome'}>
      <canvas ref={canvas} aria-hidden="true" />
      <div className="words" ref={text}>
        {children}
      </div>
    </div>
  )
}
