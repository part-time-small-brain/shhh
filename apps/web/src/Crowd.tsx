type Payment = { label: string; at: number }

const LANES = 19
const PAYMENT_LANES = [6, 3, 9, 4, 8]
const YOUR_LANE = 6
const laneTop = (lane: number) => `${(100 * (lane + 1)) / (LANES + 1)}%`

const SPOTS = (() => {
  let seed = 11
  const random = () => {
    seed = (seed * 16807) % 2147483647
    return seed / 2147483647
  }
  const spots: { x: number; lane: number }[] = []
  for (let tries = 0; spots.length < 170 && tries < 20_000; tries++) {
    const x = 2 + random() * 96
    const lane = Math.floor(random() * LANES)
    const behindCaption = lane > 9 && x < 70
    const besideYou = Math.abs(lane - YOUR_LANE) < 2 && Math.abs(x - 50) < 9
    const gap = spots.length < 80 ? 6 : 3.2
    if (!behindCaption && !besideYou && spots.every((spot) => spot.lane !== lane || Math.abs(spot.x - x) > gap)) spots.push({ x, lane })
  }
  const fromYou = ({ x, lane }: { x: number; lane: number }) => Math.hypot(x - 50, (lane - YOUR_LANE) * 7)
  return spots.sort((a, b) => fromYou(a) - fromYou(b))
})()

export function Crowd({ others, payments, title, text }: { others: number; payments: Payment[]; title: string; text: string }) {
  const last = Math.max(1, ...payments.map((payment) => payment.at))
  return (
    <aside className="crowd">
      {Array.from({ length: LANES }, (_, lane) => (
        <i key={lane} className="lane" style={{ top: laneTop(lane) }} />
      ))}
      {SPOTS.map(({ x, lane }, i) => (
        <i key={i} className={i < others ? 'other in' : 'other'} style={{ left: `${x}%`, top: laneTop(lane), transitionDelay: `${(i % 24) * 12}ms`, animationDelay: `${-(i % 11)}s` }} />
      ))}
      {PAYMENT_LANES.map((lane, i) => {
        const payment = payments[i]
        const { at } = payment ?? payments[0] ?? {}
        const x = at === undefined ? 50 : 12 + (at / last) * 72
        const row = payment ? lane : payments.length ? PAYMENT_LANES[0]! : YOUR_LANE
        return (
          <span key={lane} className="yours" style={{ left: `${x}%`, top: laneTop(row), transitionDelay: `${i * 70}ms` }}>
            {(payment || (i === 0 && !payments.length)) && <b>{payment?.label ?? 'You'}</b>}
          </span>
        )
      })}
      <div className="caption" aria-live="polite">
        <strong>{title}</strong>
        <p>{text}</p>
      </div>
    </aside>
  )
}
