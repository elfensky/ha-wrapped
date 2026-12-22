import { costsOf } from './costs.ts'
import { patternsOf } from './patterns.ts'
import { emptyHours, readHours } from './energy-hours.ts'
import type { EnergyConfig, Hour } from './energy-types.ts'
import { WrongToken, type Source } from './ha.ts'
import { Refusal } from './routes.ts'
import { solarReport, type SolarOptions } from './solar.ts'
import { planOf, type Store } from './store.ts'
import { localDate, midnight } from './time.ts'

type Year = { hours: Hour[]; zone: string }

function optionsOf(body: Record<string, unknown>): SolarOptions {
  const { panels, watts, battery } = body
  const valid = (n: unknown, min: number, max: number, whole = true) =>
    n === undefined ||
    (typeof n === 'number' && n >= min && n <= max && (!whole || Number.isInteger(n)))
  if (
    Object.keys(body).some((k) => !['panels', 'watts', 'battery'].includes(k)) ||
    !valid(panels, 1, 100) ||
    !valid(watts, 100, 1000) ||
    !valid(battery, 0, 100, false)
  )
    throw new Refusal(400, 'Check the number of panels, watts per panel and battery capacity.')
  return body as SolarOptions
}

function reports(config: EnergyConfig, read: () => Promise<Year>, demo: boolean) {
  return {
    costs: async () => {
      const { hours, zone } = await read()
      return { ...costsOf(hours, config, zone, demo), patterns: patternsOf(hours, config) }
    },
    solar: config.solar
      ? async (body: Record<string, unknown>) => {
          const options = optionsOf(body)
          return solarReport((await read()).hours, config, options)
        }
      : undefined,
  }
}

export type Reports = ReturnType<typeof reports>

function hidePauses(hours: Hour[], zone: string, store: Store) {
  for (const [date, slots] of Map.groupBy(hours, (h) => h.date)) {
    const day = Temporal.PlainDate.from(date)
    if (
      !store.pausedIn({
        zone,
        period: 'day',
        start: midnight(day, zone),
        end: midnight(day.add({ days: 1 }), zone),
      })
    )
      continue
    for (const slot of slots) {
      slot.grid = null
      slot.meters.fill(null)
    }
  }
}

/** Share one import across the reports. Owner changes invalidate even an unfinished request. */
export function energyReports(config: EnergyConfig, store: Store, open: () => Promise<Source>) {
  let cache: { month: string; expires: number; data: Promise<Year> } | undefined
  let version = 0
  let active: Source | undefined
  store.onChange(() => {
    version++
    cache = undefined
    active?.close()
  })
  const changed = () => new Refusal(409, 'The setup changed. Open the report again.')
  async function load(today: string, before: number, zone: string) {
    const check = () => {
      if (version !== before) throw changed()
    }
    const source = await open()
    try {
      check()
      active = source
      if (source.info.zone !== zone) throw changed()
      const hours = await readHours(source, config, today, check)
      check()
      hidePauses(hours, zone, store)
      return { hours, zone }
    } finally {
      if (active === source) active = undefined
      source.close()
    }
  }
  return reports(
    config,
    async () => {
      const zone = store.zone()
      if (store.status().state === 'paused')
        throw new Refusal(409, 'Resume collection to read energy history.')
      if (
        !zone ||
        !planOf(store.selection()).readable.some((i) => i.role === 'grid' && i.id === config.grid)
      )
        throw new Refusal(409, 'Select the configured grid meter and save a grid story first.')
      const today = localDate(Date.now(), zone).toString()
      const month = today.slice(0, 7)
      if (!cache || cache.month !== month || cache.expires <= Date.now()) {
        const data = load(today, version, zone).catch((error: unknown) => {
          if (cache?.data === data) cache = undefined
          if (error instanceof Refusal) throw error
          if (error instanceof WrongToken)
            throw new Refusal(
              502,
              'Home Assistant rejected the access token. Check the token, then restart this service.',
            )
          throw new Refusal(
            502,
            'Home Assistant could not supply the hourly energy history. Try again.',
          )
        })
        cache = { month, expires: Date.now() + 3_600_000, data }
      }
      return cache.data
    },
    false,
  )
}

/** Fictional loads, prices and generation, all computed locally. */
export function demoEnergy() {
  const zone = 'Europe/Brussels'
  const config: EnergyConfig = {
    grid: 'sensor.incoming',
    rate: {
      day: 0.36,
      night: 0.24,
      start: 7,
      end: 11,
      second: { start: 17, end: 22 },
      weekdaysOnly: false,
    },
    meters: [
      { id: 'sensor.work', room: 'Studio', name: 'Workstation' },
      { id: 'sensor.light', room: 'Studio', name: 'Lamp' },
      { id: 'sensor.cold', room: 'Kitchen', name: 'Fridge' },
      { id: 'sensor.wash', room: 'Kitchen', name: 'Dishwasher' },
      { id: 'sensor.heat', room: 'Workshop', name: 'Heater' },
    ],
    solar: {
      source: 'Fictional seasonal solar profile',
      exportRate: 0.03,
      watts: 430,
      profile: Array.from({ length: 12 }, (_, m) =>
        Array.from(
          { length: 24 },
          (_, h) =>
            Math.max(0, Math.cos(((h - 13) * Math.PI) / 12)) *
            (0.39 - 0.24 * Math.cos((m * Math.PI) / 6)),
        ),
      ),
    },
  }
  let year: Year | undefined
  return reports(
    config,
    async () => {
      const today = localDate(Date.now(), zone).toString()
      const end = Temporal.PlainDate.from(today).with({ day: 1 }).subtract({ days: 1 }).toString()
      if (year?.hours.at(-1)?.date !== end) {
        const hours = emptyHours(config, today, zone)
        for (const slot of hours) {
          const { hour: h, month } = slot
          const winter = Number(month.slice(5)) % 12 < 3
          const desk = h >= 8 && h < 19 ? (slot.month === end.slice(0, 7) ? 0.32 : 0.17) : 0.008
          const heater = winter && h >= 6 && h < 10 ? 0.65 : 0
          slot.meters = [desk, h >= 17 && h < 23 ? 0.026 : 0, 0.04, h === 19 ? 1.1 : 0, heater]
          slot.grid = 0.15 + slot.meters.reduce<number>((s, n) => s + n!, 0)
        }
        year = { hours, zone }
      }
      return year
    },
    true,
  )
}
