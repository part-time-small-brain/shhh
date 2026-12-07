import { type ReactNode, useEffect, useRef, useState } from 'react'
import { CAPTIONS, LABELS, SCENE_ALT } from './copy.ts'
import { ease } from './draw.ts'
import { drawPayments } from './payments.ts'
import { drawOpening, drawPortrait, follow, lightFrom, loadPortrait, type Portrait, REST } from './portrait.ts'

const captionAt = (scrolled: number, travelled: number) => (scrolled < 0.4 ? -1 : travelled < 0.2 ? 0 : travelled < 0.45 ? 1 : travelled < 0.76 ? 2 : 3)

export function Scene({ dark, children }: { dark: boolean; children: ReactNode }) {
  const track = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const hero = useRef<HTMLDivElement>(null)
  const darkNow = useRef(dark)
  const [caption, setCaption] = useState(-1)
  darkNow.current = dark

  useEffect(() => {
    const c = canvas.current!.getContext('2d')!
    const still = window.matchMedia('(prefers-reduced-motion: reduce)')
    let portrait: Portrait | undefined
    let light = REST
    let aim = REST
    let drawn = ''
    let frame = 0

    function draw(time: number) {
      frame = requestAnimationFrame(draw)
      const { clientWidth: width, clientHeight: height } = canvas.current!
      const { top, height: length } = track.current!.getBoundingClientRect()
      if (!width || !height || top < -length) return
      const ratio = Math.min(2, window.devicePixelRatio)
      const scrolled = Math.min(1, Math.max(0, -top / (length - height)))
      const open = ease(0.23, 0.36, scrolled)
      const travelled = Math.min(1, Math.max(0, (scrolled - 0.4) / 0.56))
      light = follow(light, aim)
      const view = [width, height, ratio, scrolled, darkNow.current, portrait !== undefined, light.x.toFixed(3), light.y.toFixed(3)].join()
      if (view === drawn && (open === 0 || still.matches)) return
      drawn = view

      if (canvas.current!.width !== Math.round(width * ratio) || canvas.current!.height !== Math.round(height * ratio)) {
        canvas.current!.width = Math.round(width * ratio)
        canvas.current!.height = Math.round(height * ratio)
      }
      if (open < 1) drawPortrait(c, portrait, { width, height, ratio, zoom: ease(0, 0.3, scrolled), light, dark: darkNow.current })
      if (open > 0) {
        c.setTransform(ratio, 0, 0, ratio, 0, 0)
        c.save()
        if (open < 1) {
          drawOpening(c, width, height, open)
          c.clip()
        }
        drawPayments(c, { width, height, travelled, shown: ease(0.34, 0.4, scrolled), seconds: still.matches ? 40 : time / 1000, labels: LABELS })
        c.restore()
      }
      const visible = 1 - ease(0.015, 0.1, scrolled)
      hero.current!.style.opacity = String(visible)
      hero.current!.style.visibility = visible < 0.02 ? 'hidden' : 'visible'
      setCaption(captionAt(scrolled, travelled))
    }

    const onMove = (event: PointerEvent) => {
      if (event.pointerType !== 'touch') aim = lightFrom(event.clientX, event.clientY, canvas.current!.clientWidth, canvas.current!.clientHeight)
    }
    const onLeave = () => {
      aim = REST
    }
    window.addEventListener('pointermove', onMove, { passive: true })
    document.documentElement.addEventListener('pointerleave', onLeave)
    frame = requestAnimationFrame(draw)
    loadPortrait().then(
      (loaded) => {
        portrait = loaded
      },
      () => {},
    )
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('pointermove', onMove)
      document.documentElement.removeEventListener('pointerleave', onLeave)
    }
  }, [])

  return (
    <div className="track" ref={track}>
      <div className="stage">
        <canvas ref={canvas} role="img" aria-label={SCENE_ALT} />
        <div className="hero" ref={hero}>
          {children}
        </div>
        <div className="captions">
          {CAPTIONS.map(({ title, text }, i) => (
            <div key={title} className={i === caption ? 'on' : ''}>
              <h2>{title}</h2>
              <p>{text}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
