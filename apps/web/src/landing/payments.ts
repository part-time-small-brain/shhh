import { blend, ease, FOG, HOT, INK, NARROW, rgb } from './draw.ts'

let seed = 7
const random = () => {
  seed = (seed * 16807) % 2147483647
  return seed / 2147483647
}
const OTHERS = Array.from({ length: 120 }, () => ({ lane: random(), start: random(), speed: 0.012 + random() * 0.02 }))
const SHUFFLE = Array.from({ length: 60 }, random)
const YOURS = [
  { offset: 0, lane: 0 },
  { offset: 0.16, lane: 3 },
  { offset: -0.14, lane: -2 },
  { offset: 0.27, lane: -4 },
  { offset: -0.25, lane: 5 },
]

export type Labels = { deposit: string; service: string; accounts: string; pool: string; market: string }

export function drawPayments(
  c: CanvasRenderingContext2D,
  { width, height, travelled, shown, seconds, labels }: { width: number; height: number; travelled: number; shown: number; seconds: number; labels: Labels },
) {
  const narrow = width < NARROW
  const gap = narrow ? 30 : 38
  const count = Math.min(SHUFFLE.length, Math.ceil(height / gap) + 1)
  const lanes = Array.from({ length: count }, (_, i) => height / 2 + (i - Math.floor(count / 2)) * gap)
  const order = lanes.map((_, i) => i).sort((a, b) => SHUFFLE[a]! - SHUFFLE[b]!)
  const meeting = height * (narrow ? 0.34 : 0.42)
  const unit = Math.max(width, 620)
  const camera = travelled * 3.3 * unit

  const laneY = (lane: number, x: number) => {
    const mixed = lanes[lane]! + (lanes[order[lane]!]! - lanes[lane]!) * ease(1.1 * unit, 1.75 * unit, x)
    return mixed + (meeting - mixed) * ease(2.65 * unit, 3.35 * unit, x)
  }
  const dot = (x: number, y: number, radius: number) => {
    c.globalAlpha = shown * (1 - ease(3.15 * unit, 3.4 * unit, x))
    c.beginPath()
    c.arc(x - camera, y, radius, 0, 7)
    c.fill()
  }

  c.fillStyle = rgb(INK)
  c.fillRect(0, 0, width, height)
  c.strokeStyle = c.fillStyle = rgb(FOG)
  c.lineWidth = 1.2
  for (let lane = 0; lane < count; lane++) {
    c.beginPath()
    for (let x = 0; x <= width + 12; x += 12) c.lineTo(x, laneY(lane, x + camera))
    c.stroke()
  }
  if (shown <= 0) return

  for (const { lane, start, speed } of OTHERS) {
    const x = ((start + seconds * speed) % 1) * 3.5 * unit
    dot(x, laneY(Math.floor(lane * count), x), 5)
  }
  const yours = camera + width / 2
  const joined = ease(1.2 * unit, 1.6 * unit, yours)
  const spread = ease(1.25 * unit, 1.65 * unit, yours)
  const home = lanes.reduce((best, y, lane) => (Math.abs(y - meeting) < Math.abs(lanes[best]! - meeting) ? lane : best), 0)
  c.fillStyle = blend(HOT, FOG, joined)
  for (const { offset, lane } of YOURS) {
    const x = yours + offset * unit * spread
    const target = Math.min(count - 1, Math.max(0, home + lane))
    dot(x, laneY(home, x) + (laneY(target, x) - laneY(home, x)) * spread, 13 - 8 * joined)
  }

  c.globalAlpha = 1
  c.fillStyle = rgb(FOG)
  const merged = 3.3 * unit - camera
  const taper = 0.12 * unit
  c.beginPath()
  c.moveTo(merged - taper, meeting)
  c.quadraticCurveTo(merged, meeting - 8, merged + taper, meeting - 8)
  c.lineTo(merged + 2 * unit, meeting - 8)
  c.lineTo(merged + 2 * unit, meeting + 8)
  c.lineTo(merged + taper, meeting + 8)
  c.quadraticCurveTo(merged, meeting + 8, merged - taper, meeting)
  c.fill()

  c.font = `600 ${narrow ? 16 : 19}px 'Archivo Variable', 'Helvetica Neue', Arial, sans-serif`
  c.textAlign = 'center'
  c.textBaseline = 'middle'
  const label = (text: string, x: number, y: number, alpha = 1) => {
    const size = c.measureText(text).width + 22
    c.globalAlpha = shown * alpha
    c.fillStyle = rgb(INK)
    c.fillRect(x - camera - size / 2, y - 16, size, 32)
    c.fillStyle = '#f1f3f2'
    c.fillText(text, x - camera, y + 1)
  }
  label(labels.deposit, yours, meeting - 48, 1 - joined)
  label(labels.service, 1.43 * unit, height * 0.1)
  label(labels.accounts, 2.25 * unit, height * 0.1)
  label(labels.pool, 3.02 * unit, height * 0.1)
  label(labels.market, 3.72 * unit, meeting - 48)
  c.globalAlpha = 1
}
