import type { Costs, EnergyConfig, Hour, Series, Usage } from './energy-types.ts'

function sum(parts: Usage[]): Usage {
  let hours = 0,
    expected = 0,
    kwh = 0,
    cost = 0
  for (const p of parts) {
    expected += p.expected
    if (p.kwh === null || p.cost === null) continue
    hours += p.hours
    kwh += p.kwh
    cost += p.cost
  }
  return { hours, expected, kwh: hours ? kwh : null, cost: hours ? cost : null }
}

/** Each covered meter-hour contributes exactly once. The grid stays separate from every room. */
export function costsOf(hours: Hour[], config: EnergyConfig, zone: string, demo: boolean): Costs {
  const { rate } = config
  const groups = Map.groupBy(hours, (h) => h.month)
  const months = [...groups.keys()]
  const series = (name: string, room: string, read: (h: Hour) => number | null): Series => {
    const usage = Array.from(groups.values(), (rows) =>
      sum(
        rows.map((h) => {
          const kwh = read(h)
          const cost = kwh === null ? null : kwh * (h.dayRate ? rate.day : rate.night)
          return { kwh, cost, expected: 1, hours: kwh === null ? 0 : 1 }
        }),
      ),
    )
    return { name, room, months: usage, total: sum(usage) }
  }
  const grid = series('Grid import', '', (h) => h.grid)
  const devices = config.meters.map(({ name, room }, i) =>
    series(name, room, (h) => h.meters[i] ?? null),
  )
  const rooms = Array.from(
    Map.groupBy(devices, (d) => d.room),
    ([room, children]) => {
      const usage = months.map((_, i) => sum(children.map((c) => c.months[i]!)))
      return { room, name: room, children, months: usage, total: sum(usage) }
    },
  )
  return { months, rate, grid, rooms, from: hours[0]!.date, to: hours.at(-1)!.date, zone, demo }
}
