import { FOG, INK, rgb } from './draw.ts'

type LiveLayer = 'neck' | 'face' | 'hand' | 'hair'
type Layer = [path: number | LiveLayer, fill: string | 0, stroke: string | 0, width: number, clip: number]
type File = { paths: string[]; light: Layer[]; dark: Layer[]; ribs: { step: number; b64: string }; strands: number[][] }
type Line = { x: number; n: number; y: Float32Array; nx: Float32Array; ny: Float32Array; nz: Float32Array; shade: Float32Array }
type Strand = { side: number; across: number; luck: number; points: { x: number; y: number; nx: number; ny: number; along: number }[] }
type Box = { left: number; top: number; right: number; bottom: number }

type Light = { x: number; y: number }
export type Size = { width: number; height: number; narrow: boolean; text?: number }
export type Portrait = { paths: Path2D[]; light: Layer[]; dark: Layer[]; step: number; lines: Record<'neck' | 'face' | 'hand', Line[]>; strands: Strand[] }

const REST: Light = { x: -0.5, y: -0.52 }

// The artwork lives in a 1440 by 900 space
const LIPS = { x: 1020, y: 434 }
const MIDDLE = 1018
const LINE_HALF_GAP = 3.124
const GROUND_GAP = 6.25
const STRAND_STEPS = 44

const smooth = (values: Float32Array) =>
  values.map((_, i) => {
    const near = values.subarray(Math.max(0, i - 2), i + 3)
    return near.reduce((sum, value) => sum + value, 0) / near.length
  })

function readLines(b64: string) {
  const bytes = Uint8Array.from(atob(b64), (char) => char.charCodeAt(0))
  const view = new DataView(bytes.buffer)
  const lines: Portrait['lines'] = { neck: [], face: [], hand: [] }
  for (let at = 0; at < bytes.length; ) {
    const group = (['neck', 'face', 'hand'] as const)[view.getUint8(at)]!
    const x = view.getUint16(at + 1, true) / 40 + 300
    const n = view.getUint16(at + 3, true)
    at += 5
    const read = (value: (offset: number) => number) => smooth(Float32Array.from({ length: n }, (_, i) => value(at + i * 5)))
    const y = read((offset) => view.getUint16(offset, true) / 50 - 100)
    const nx = read((offset) => (view.getUint8(offset + 2) - 128) / 127)
    const ny = read((offset) => (view.getUint8(offset + 3) - 128) / 127)
    const shade = read((offset) => view.getUint8(offset + 4) / 190)
    const nz = nx.map((value, i) => Math.sqrt(Math.max(0, 1 - value ** 2 - ny[i]! ** 2)))
    lines[group].push({ x, n, y, nx, ny, nz, shade })
    at += n * 5
  }
  return lines
}

function readStrands(curves: number[][]): Strand[] {
  let seed = 5
  return curves.map(([side = 0, across = 0, ...c]) => {
    seed = (seed * 16807) % 2147483647
    const points = Array.from({ length: STRAND_STEPS + 1 }, (_, i) => {
      const u = i / STRAND_STEPS
      const v = 1 - u
      const at = (m: number) => v ** 3 * c[m]! + 3 * u * v * v * c[2 + m]! + 3 * u * u * v * c[4 + m]! + u ** 3 * c[6 + m]!
      const slope = (m: number) => v * v * (c[2 + m]! - c[m]!) + 2 * u * v * (c[4 + m]! - c[2 + m]!) + u * u * (c[6 + m]! - c[4 + m]!)
      const length = Math.hypot(slope(0), slope(1)) || 1
      return { x: at(0), y: at(1), nx: -slope(1) / length, ny: slope(0) / length, along: u }
    })
    return { side, across, luck: seed / 2147483647, points }
  })
}

let loading: Promise<Portrait> | undefined

export function loadPortrait(): Promise<Portrait> {
  loading ??= readPortrait().catch((error: unknown) => {
    loading = undefined
    throw error
  })
  return loading
}

async function readPortrait(): Promise<Portrait> {
  const file = (await (await fetch('/portrait.json')).json()) as File
  return {
    paths: file.paths.map((path) => new Path2D(path)),
    light: file.light,
    dark: file.dark,
    step: file.ribs.step,
    lines: readLines(file.ribs.b64),
    strands: readStrands(file.strands),
  }
}

function layout({ width, height, narrow, text = 320 + Math.min(180, width * 0.23) + (width < 360 ? 40 : 0) }: Size) {
  if (narrow) {
    const scale = Math.max(0.12, Math.min(width / 720, (height - text) / 1060))
    return { scale, x: width / 2, bottom: 885 }
  }
  const scale = Math.min(height / 900, width / 1250)
  return { scale, x: Math.max(width * 0.707, width - 560 * scale), bottom: 900 }
}

function lightFrom(cursorX: number, cursorY: number, size: Size): Light {
  const { scale, x } = layout(size)
  const reach = (distance: number) => Math.max(-1, Math.min(1, distance / (430 * scale)))
  return { x: reach(cursorX - x), y: 0.8 * reach(cursorY - (size.height - 520 * scale)) }
}

function drawLines(c: CanvasRenderingContext2D, lines: Line[], step: number, light: Light, box: Box) {
  const length = Math.hypot(light.x, light.y, 0.69)
  c.beginPath()
  for (const line of lines) {
    const from = Math.max(0, Math.floor((box.left - line.x) / step) - 1)
    const to = Math.min(line.n - 1, Math.ceil((box.right - line.x) / step) + 1)
    if (to - from < 2) continue
    const heights = [from, (from + to) >> 1, to].map((i) => line.y[i]!)
    if (Math.max(...heights) < box.top - 40 || Math.min(...heights) > box.bottom + 40) continue
    const lower: [number, number][] = []
    for (let i = from; i <= to; i++) {
      const lit = Math.max(0, (line.nx[i]! * light.x + line.ny[i]! * light.y + line.nz[i]! * 0.69) / length) * line.shade[i]!
      const half = LINE_HALF_GAP * (0.045 + 0.84 * Math.min(1, Math.max(0, 1.02 - lit * 1.12)) ** 1.25)
      const x = line.x + i * step
      if (i === from) c.moveTo(x, line.y[i]! - half)
      else c.lineTo(x, line.y[i]! - half)
      lower.push([x, line.y[i]! + half])
    }
    for (const [x, y] of lower.reverse()) c.lineTo(x, y)
    c.closePath()
  }
  c.fill()
}

function strandWidth({ side, across, luck }: Strand, along: number, light: Light, dark: boolean): number {
  const lit = side ? Math.max(0.2, 0.58 + 0.36 * side * light.x) : Math.exp(-(((across - light.x * 0.6) / 0.55) ** 2))
  const middle = (side ? 0.46 : 0.6) + 0.03 * (luck - 0.5) + 0.14 * (light.y - REST.y)
  const shine = Math.exp(-(((along - middle) / (0.16 + 0.1 * luck)) ** 2))
  const tip = 0.35 * Math.exp(-(((along - 0.93) / 0.08) ** 2))
  const width = dark
    ? 1.45 * (1 - 0.95 * Math.max(lit, 0.5) * shine * (0.6 + 0.4 * luck)) * (0.87 - 0.1 * side * light.x) * (0.75 + 0.5 * luck)
    : lit * (2.31 * (0.55 + 0.6 * luck) * shine + 0.99 * luck * tip)
  return Math.max(0.264, width)
}

function drawHair(c: CanvasRenderingContext2D, strands: Strand[], light: Light, dark: boolean, box: Box) {
  c.beginPath()
  for (const strand of strands) {
    if (strand.points[STRAND_STEPS]!.y < box.top) continue
    const sides = strand.points.map(({ x, y, nx, ny, along }) => {
      const half = strandWidth(strand, along, light, dark)
      return [x + nx * half, y + ny * half, x - nx * half, y - ny * half] as const
    })
    sides.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)))
    for (const [, , x, y] of sides.reverse()) c.lineTo(x, y)
    c.closePath()
  }
  c.fill()
}

export function drawPortrait(
  c: CanvasRenderingContext2D,
  portrait: Portrait | undefined,
  { size: stage, ratio, zoom, light, dark }: { size: Size; ratio: number; zoom: number; light: Light; dark: boolean },
) {
  const { width, height } = stage
  const { scale, x, bottom } = layout(stage)
  const closer = (7 * Math.max(1, 0.8 / scale)) ** zoom
  const size = scale * closer
  const start = { x: x + (LIPS.x - MIDDLE) * scale, y: height - (bottom - LIPS.y) * scale }
  const lips = { x: start.x + (width / 2 - start.x) * zoom, y: start.y + (height / 2 - start.y) * zoom }

  c.setTransform(ratio, 0, 0, ratio, 0, 0)
  c.fillStyle = rgb(dark ? INK : FOG)
  c.fillRect(0, 0, width, height)
  const ground = stage.narrow ? c.createLinearGradient(0, stage.text ?? height * 0.5, 0, (stage.text ?? height * 0.5) + height * 0.12) : c.createLinearGradient(width * 0.36, 0, width * 0.56, 0)
  const strength = dark ? 0.5 : 1
  const groundColor = (alpha: number) => `rgba(${(dark ? FOG : INK).join()},${alpha * strength})`
  ground.addColorStop(0, groundColor(Math.min(1, (closer - 1) / 2)))
  ground.addColorStop(1, groundColor(1))
  c.fillStyle = ground
  const gap = GROUND_GAP * size
  for (let y = lips.y % gap; y < height; y += gap) c.fillRect(0, y, width, Math.min(1.2, 0.13 * gap))
  if (!portrait) return

  const left = lips.x - LIPS.x * size
  const top = lips.y - LIPS.y * size
  const box = { left: -left / size, top: -top / size, right: (width - left) / size, bottom: (height - top) / size }
  c.setTransform(ratio * size, 0, 0, ratio * size, ratio * left, ratio * top)
  c.lineJoin = c.lineCap = 'round'
  for (const [path, fill, stroke, lineWidth, clip] of dark ? portrait.dark : portrait.light) {
    if (fill) c.fillStyle = fill
    if (path === 'hair') {
      c.save()
      c.clip(portrait.paths[clip]!)
      drawHair(c, portrait.strands, light, dark, box)
      c.restore()
    } else if (typeof path === 'string') {
      drawLines(c, portrait.lines[path], portrait.step, light, box)
    } else {
      if (fill) c.fill(portrait.paths[path]!)
      if (!stroke) continue
      c.strokeStyle = stroke
      c.lineWidth = lineWidth
      c.stroke(portrait.paths[path]!)
    }
  }
}

export function drawOpening(c: CanvasRenderingContext2D, width: number, height: number, open: number) {
  const tall = open * open * height * 1.6
  const wide = width * (0.05 + 2.4 * open)
  c.beginPath()
  c.moveTo(width / 2 - wide, height / 2)
  c.quadraticCurveTo(width / 2, height / 2 - tall, width / 2 + wide, height / 2)
  c.quadraticCurveTo(width / 2, height / 2 + tall, width / 2 - wide, height / 2)
}

// a portrait that takes over from another starts with its light
let shared = { light: REST, aim: REST }

export function followPointer(sizeNow: () => Size) {
  let { light, aim } = shared
  const onMove = (event: PointerEvent) => {
    if (event.pointerType !== 'touch') aim = lightFrom(event.clientX, event.clientY, sizeNow())
  }
  const onLeave = () => {
    aim = REST
  }
  window.addEventListener('pointermove', onMove, { passive: true })
  document.documentElement.addEventListener('pointerleave', onLeave)
  return {
    light() {
      light = { x: light.x + (aim.x - light.x) * 0.09, y: light.y + (aim.y - light.y) * 0.09 }
      shared = { light, aim }
      return light
    },
    stop() {
      window.removeEventListener('pointermove', onMove)
      document.documentElement.removeEventListener('pointerleave', onLeave)
    },
  }
}
