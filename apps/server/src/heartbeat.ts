export type Heartbeat = { name: string; beat(): void; alive(): boolean }

// starts silent, so a process that keeps crashing never looks alive
export function heartbeat(name: string, maxAgeMs: number): Heartbeat {
  let last = 0
  return {
    name,
    beat() {
      last = Date.now()
    },
    alive: () => Date.now() - last < maxAgeMs,
  }
}
