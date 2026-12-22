import type { EnergyConfig, Hour, Costs } from './energy-types.ts'
type Slot = { hours: number; expected: number; kwh: number | null }
export type Pattern = { name: string; room: string; slots: Slot[]; expensive: number | null }
export type Report = Costs & { patterns: Pattern[] }

/** Aggregate by local clock hour. A repeated hour contributes twice to both the sum and the time. */
export function patternsOf(hours: Hour[], config: EnergyConfig): Pattern[] {
  const { day, night } = config.rate
  function profile(name: string, room: string, read: (h: Hour) => number | null) {
    const slots = Array.from({ length: 24 }, (): Slot => ({ hours: 0, expected: 0, kwh: null }))
    let expensive: number | null = null
    for (const h of hours) {
      const slot = slots[h.hour]!
      slot.expected++
      const kwh = read(h)
      if (kwh === null) continue
      slot.hours++
      slot.kwh = (slot.kwh ?? 0) + kwh
      if (h.dayRate ? day > night : night > day) expensive = (expensive ?? 0) + kwh
    }
    return { name, room, slots, expensive }
  }
  return [
    profile('Grid import', '', (h) => h.grid),
    ...config.meters.map(({ name, room }, i) => profile(name, room, (h) => h.meters[i] ?? null)),
  ]
}
