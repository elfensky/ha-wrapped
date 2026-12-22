import { match } from './catalogue.ts'
import type { Item, Kind } from './ha.ts'
import type { Observation } from './measure.ts'
import { factsFor } from './reconcile.ts'
import type { Home } from './routes.ts'
import { confirm, scopeOf, type Confirmed } from './selection.ts'
import { saveSelection } from './setup.ts'
import { planOf, type Selection } from './store.ts'
import { bins, localDate, midnight, type Window } from './time.ts'

const ZONE = 'Europe/Brussels'
/** The completed days with evidence. */
const DAYS = 430
/** Days ago. The partial day ends at 14:00. They are too old to spoil the comparison of this week with the one before. */
const GAP = [24, 25]
const PARTIAL = 16

const device = (
  id: string,
  area: string,
  label: string,
  kind: Kind,
  more: Partial<Item> = {},
): Item => ({ id, registryId: `fictional-${id}`, area, label, kind, unit: null, ...more })

/** The chosen devices. A role is here only when an owner would have to confirm it. */
const chosen: Item[] = [
  device('binary_sensor.office_presence', 'Office', 'Office presence', 'presence'),
  device('sensor.office_co2', 'Office', 'Office CO₂', 'co2', { unit: 'ppm' }),
  device('binary_sensor.hallway_motion', 'Hallway', 'Hallway motion', 'motion'),
  device('sensor.grid_import', 'Garage', 'Grid import', 'energy', { unit: 'kWh', role: 'grid' }),
  device('sensor.washer_power', 'Laundry', 'Washer plug', 'power', {
    unit: 'W',
    role: 'plug:Washer',
    profile: { startWatts: 10, idleWatts: 5 },
  }),
  device('event.front_door', 'Hallway', 'Front door', 'doorbell'),
  device('binary_sensor.cat_flap', 'Kitchen', 'Cat flap', 'contact', { role: 'flap' }),
].map((item) => ({ ...item, selected: true }))

const devices = [
  ...chosen,
  device('binary_sensor.bedroom_presence', 'Bedroom', 'Bedroom presence', 'presence'),
  device('sensor.solar_export', 'Garage', 'Solar export', 'energy', { unit: 'kWh' }),
  device('light.desk_lamp', 'Office', 'Desk lamp', 'other'),
]

type Reading = [hour: number, value: number | string]
type Day = { number: number; month: number; weekend: boolean }

/** A meter that starts at zero each day, because only its increments count. */
function meter({ number, month }: Day): Reading[] {
  const winter = 1 + Math.abs(month - 7) / 10
  let total = 0
  return Array.from({ length: 25 }, (_, hour): Reading => {
    const reading: Reading = [hour, total]
    const evening = hour >= 17 && hour < 22
    total += winter * (hour < 5 ? 0.3 : evening ? 1.1 : 0.5 + (number % 4) / 10)
    return reading
  })
}

const on = (isSuchDay: boolean, ...readings: Reading[]) => (isSuchDay ? readings : [])

/** What each chosen device reports on a day, always the same for the same date. */
const habits: Record<string, (day: Day) => Reading[]> = {
  'binary_sensor.office_presence': ({ number, weekend }) => [
    [0, 'off'],
    [weekend ? 10 : 8.5, 'on'],
    [weekend ? 10.5 : 12, 'off'],
    [13, 'on'],
    [weekend ? 14 : 16.5 + (number % 3) / 2, 'off'],
  ],
  'sensor.office_co2': ({ number, weekend }) => [
    [0, 610],
    [8.5, weekend ? 640 : 820],
    [10, weekend ? 780 : 1020 + (number % 4) * 40],
    [12, 760],
    [14, weekend ? 720 : 1040],
    [17.5, 640],
  ],
  'binary_sensor.hallway_motion': ({ number }) => [
    [0, 'off'],
    ...on(number % 5 < 2, [2.25, 'on'], [2.5, 'off']),
    [19, 'on'],
    [19.5, 'off'],
  ],
  'sensor.grid_import': meter,
  'sensor.washer_power': ({ number }) => [[0, 1], ...on(number % 3 === 0, [10, 420], [11.25, 1])],
  'event.front_door': ({ number }) => [
    [0, 'available'],
    ...[11, 13.5, 16].slice(0, [0, 0, 1, 0, 3, 0, 2][number % 7]).map((h): Reading => [h, 'press']),
  ],
  'binary_sensor.cat_flap': ({ number }) => [
    [0, 'off'],
    ...[3.5, 6.5, 8, 12.25, 17, 18.5, 21, 22.5].slice(number % 2).flatMap((hour): Reading[] => [
      [hour, 'on'],
      [hour + 0.05, 'off'],
    ]),
  ],
}

const today = () => localDate(Date.now(), ZONE)

/** The readings of one local day, for `factsFor`. */
function readingsOf(items: Confirmed[], w: Window): Observation[] {
  const date = localDate(w.start, ZONE)
  const ago = date.until(today()).days
  if (ago < 1 || ago > DAYS || GAP.includes(ago)) return []
  const number = Temporal.PlainDate.from('2000-01-01').until(date).days
  const day = { number, month: date.month, weekend: date.dayOfWeek > 5 }
  const at = (hour: number) => {
    const plainTime = Temporal.PlainTime.from('00:00').add({ minutes: Math.round(hour * 60) })
    const time = date.toZonedDateTime({ timeZone: ZONE, plainTime })
    return hour === 24 ? w.end : time.epochMilliseconds
  }
  const isPartial = ago === PARTIAL
  return items.flatMap(({ id, role }) => {
    const readings: [number, Observation['value']][] = habits[id]?.(day) ?? []
    const kept = isPartial ? readings.filter(([hour]) => hour < 14) : readings
    if (isPartial) kept.push([14, null])
    return kept.map(([hour, value]) => ({ at: at(hour), role, value, id: `${id}@${hour}` }))
  })
}

/**
 * A fictional home in memory. A change follows the rules of a real one and lasts until the service
 * stops. It has no AI Task, so nothing can be sent.
 */
export function demoHome(): Home {
  let selection: Selection
  let paused: boolean

  const store: Home['store'] = {
    zone: () => ZONE,
    setZone: () => {},
    matchInventory: () => false,
    selection: () => selection,
    saveSelection: (items, ids) => {
      const confirmed = confirm(items)
      const versions = confirmed.map((i) => [scopeOf(i.role), { version: 1, start: '' }])
      selection = {
        items: confirmed,
        ids: [...new Set(ids)],
        versions: Object.fromEntries(versions) as Selection['versions'],
        review: [],
      }
    },
    read: (w) =>
      bins({ ...w, period: 'month' }).flatMap((day) =>
        factsFor(planOf(selection), day, readingsOf(selection.items, day)),
      ),
    removed: () => [],
    newestVersions: () => new Map(),
    pause: () => {
      paused = true
    },
    resume: () => {
      paused = false
    },
    deleteStories: (ids) => {
      selection = { ...selection, ids: selection.ids.filter((id) => !ids.includes(id)) }
    },
    reset: () => {
      selection = { items: [], ids: [], versions: {}, review: [] }
      paused = false
      const ready = match(chosen).filter((m) => m.status === 'ready')
      saveSelection(
        store,
        chosen,
        ready.map((m) => m.id),
      )
    },
    status: () => ({
      state: paused ? 'paused' : selection.ids.length ? 'collecting' : 'idle',
      lastCheck: new Date().toISOString(),
      lastImport: new Date(midnight(today(), ZONE)).toISOString(),
      earliest: today().subtract({ days: DAYS }).toString(),
      failedDates: [],
      review: [],
    }),
  }
  store.reset()
  return {
    demo: true,
    store,
    look: async () => ({
      info: { name: 'Fictional home', zone: ZONE },
      inventory: { mode: 'registry', items: devices },
    }),
  }
}
