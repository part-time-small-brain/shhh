type Rgb = [number, number, number]
export const FOG: Rgb = [214, 218, 217]
export const INK: Rgb = [17, 19, 18]
export const HOT: Rgb = [255, 74, 28]
export const NARROW = '(max-width: 759px), (max-aspect-ratio: 1/1)'

export const rgb = (color: Rgb) => `rgb(${color.join()})`

export const blend = (from: Rgb, to: Rgb, amount: number) =>
  `rgb(${from.map((channel, i) => Math.round(channel + (to[i]! - channel) * amount)).join()})`

export function ease(from: number, to: number, value: number): number {
  const t = Math.min(1, Math.max(0, (value - from) / (to - from)))
  return t * t * (3 - 2 * t)
}
