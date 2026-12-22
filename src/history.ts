import type { Item } from './ha.ts'
import type { Observation } from './measure.ts'
import type { Window } from './time.ts'

/** The two ways to read from Home Assistant. Both reject with a short, redacted error. */
export type Reader = {
  command: (type: string, params?: Record<string, unknown>) => Promise<unknown>
  get: (path: string) => Promise<unknown>
}

/** The parts of a Home Assistant state that count as evidence. */
export type State = {
  id: string
  value: string
  changed: Temporal.Instant
  unit: string | null
  /** Home Assistant has no such entity. */
  absent?: true
}

type Value = Observation['value']
type Convert = Record<string, (value: number) => number>

const HOUR = 3_600_000
const kilowattHours: Convert = { Wh: (v) => v / 1000, kWh: (v) => v, MWh: (v) => v * 1000 }
const watts: Convert = { W: (v) => v, kW: (v) => v * 1000 }

/** Kinds whose states need a unit. The statistics of the grid come in kWh. */
const withUnit = ['co2', 'plug']

const words = (list: string) => new Set(list.trim().split(/\s+/))
/**
 * Appliance states of home_connect, miele, smartthings, lg_thinq and electrolux. A pause or a hold
 * does not end a run. A state in neither group, such as a failure, is no evidence.
 */
const running = words(`
  run running in_use pause paused rinse_hold actionrequired
  detecting add_drain checking_turbidity dispensing prewash soaking softening steam_softening
  rinsing spinning drying cooling shoes_module refreshing steam sterilize cleaning working
  preheat preheating preheat_complete preheating_is_done cook cooking_in_progress proofing
`)
const idle = words(`
  off on idle inactive standby initial initializing power_off power_on sleep stop
  ready ready_to_start programmed waiting_to_start reserved delayedstart delayed_start
  finished program_ended end_of_cycle end running_end complete done cook_complete cleaning_is_done
`)

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const text = (value: unknown) => (typeof value === 'string' && value ? value : null)

export function instant(value: unknown): Temporal.Instant | null {
  try {
    return typeof value === 'string' ? Temporal.Instant.from(value) : null
  } catch {
    return null
  }
}

const fromMs = (ms: number) => Temporal.Instant.fromEpochMilliseconds(ms)
const iso = (ms: number) => new Date(ms).toISOString()

function convert(value: number, unit: string | null, table: Convert): number | null {
  const factor = unit !== null && Object.hasOwn(table, unit) ? table[unit] : undefined
  return factor && Number.isFinite(value) ? factor(value) : null
}

export const isEnergyUnit = (unit: string | null) => convert(0, unit, kilowattHours) !== null
export const isPowerUnit = (unit: string | null) => convert(0, unit, watts) !== null

const onOff = (raw: string) => (raw === 'on' || raw === 'off' ? raw : null)
// Number('') is 0, and an empty state is no evidence.
const numeric = (raw: string) => (raw.trim() ? Number(raw) : NaN)

function cycle(raw: string, binary: boolean): Value {
  // On an appliance sensor, 'on' means switched on without a program.
  if (binary) return onOff(raw) && (raw === 'on' ? 'running' : 'idle')
  const word = raw.toLowerCase()
  if (running.has(word)) return 'running'
  return idle.has(word) ? 'idle' : null
}

function doorbell(raw: string, previous?: string): Value {
  if (onOff(raw)) return raw === 'on' && previous === 'off' ? 'press' : 'available'
  if (!instant(raw)) return null
  // An event is unknown only until its first press ever. After 'unavailable', the time can be old.
  const isKnown = previous === 'unknown' || instant(previous)
  return raw !== previous && isKnown ? 'press' : 'available'
}

type Rule = (raw: string, unit: string | null, previous?: string, binary?: boolean) => Value

const kinds: Record<string, Rule> = {
  presence: onOff,
  motion: onOff,
  flap: onOff,
  co2: (raw, unit) => convert(numeric(raw), unit, { ppm: (v) => v }),
  grid: (raw, unit) => convert(numeric(raw), unit, kilowattHours),
  plug: (raw, unit) => convert(numeric(raw), unit, watts),
  cycle: (raw, _unit, _previous, binary = false) => cycle(raw, binary),
  doorbell: (raw, _unit, previous) => doorbell(raw, previous),
}

/** The confirmed role of an item, and the part that selects its rules. */
function roleOf({ role }: Item) {
  const [kind = ''] = role?.split(/[:#]/) ?? []
  if (!role || !Object.hasOwn(kinds, kind)) {
    throw new Error('A selected item has no supported role')
  }
  return { role, kind }
}

/**
 * The measure.ts value of a raw state. `previous` is the raw state before it, if known. `binary`
 * marks a binary sensor.
 */
export function normalise(
  role: string,
  raw: string,
  unit: string | null,
  previous?: string,
  binary = false,
): Value {
  if (!raw || raw === 'unavailable' || raw === 'unknown') return null
  const [kind = ''] = role.split(/[:#]/)
  return kinds[kind]?.(raw, unit, previous, binary) ?? null
}

export function parseState(row: unknown): State | null {
  if (!isRecord(row)) return null
  const { entity_id: id, state: value, last_changed, attributes } = row
  const changed = instant(last_changed)
  if (typeof id !== 'string' || typeof value !== 'string' || !changed) return null
  return {
    id,
    value,
    changed,
    unit: isRecord(attributes) ? text(attributes.unit_of_measurement) : null,
  }
}

/** Stands in for a state that Home Assistant does not have. */
export const missing = (id: string, changed: Temporal.Instant): State => ({
  id,
  value: 'unavailable',
  changed,
  unit: null,
  absent: true,
})

/**
 * Turns the states of one item, in order, into observations. An update that changed only
 * attributes gives null.
 */
export function observer(item: Item): (state: State) => Observation | null {
  const { role } = roleOf(item)
  const binary = item.id.startsWith('binary_sensor.')
  let last: State | undefined
  return (state) => {
    if (last && last.value === state.value && last.changed.equals(state.changed)) return null
    const value = normalise(role, state.value, state.unit, last?.value, binary)
    last = state
    return {
      at: state.changed.epochMilliseconds,
      role,
      value,
      id: `${item.id}@${state.changed.toString()}`,
    }
  }
}

async function readStates(
  ha: Reader,
  items: Item[],
  w: Window,
  attributes: boolean,
): Promise<Observation[]> {
  if (!items.length) return []
  // shortcut: one URL holds about 150 entities, split the request when selections grow past that.
  // The default filter of this endpoint drops attribute-only updates and keeps every state change.
  const query = new URLSearchParams({
    filter_entity_id: items.map((i) => i.id).join(),
    end_time: iso(w.end),
    ...(attributes ? {} : { no_attributes: '1' }),
  })
  const body = await ha.get(`/api/history/period/${iso(w.start)}?${query}`)
  if (!Array.isArray(body)) throw new Error('Home Assistant sent an unexpected history reply')
  const states = body.flat().flatMap((row) => parseState(row) ?? [])
  return items.flatMap((item) => {
    const own = states.filter((s) => s.id === item.id)
    const known = own[0] && own[0].changed.epochMilliseconds <= w.start
    const observe = observer(item)
    return (known ? own : [missing(item.id, fromMs(w.start)), ...own]).flatMap(
      (s) => observe(s) ?? [],
    )
  })
}

/** Cumulative kWh at the end of each hour, with one reading on each side of the window. */
async function readEnergy(ha: Reader, items: Item[], w: Window): Promise<Observation[]> {
  if (!items.length) return []
  // An interval that reaches further than this from the window proves nothing inside it.
  const margin = 48 * HOUR
  const body = await ha.command('recorder/statistics_during_period', {
    start_time: iso(w.start - margin),
    end_time: iso(w.end + margin),
    statistic_ids: items.map((i) => i.id),
    period: 'hour',
    units: { energy: 'kWh' },
    types: ['sum'],
  })
  if (!isRecord(body)) throw new Error('Home Assistant sent an unexpected statistics reply')
  return items.flatMap((item) => {
    const { role } = roleOf(item)
    const reading = (at: number, value: number | null): Observation => ({
      at,
      role,
      value: isEnergyUnit(item.unit) ? value : null,
      id: `${item.id}@hour:${iso(at)}`,
    })
    const rows = body[item.id]
    const readings = (Array.isArray(rows) ? rows : []).flatMap((row: unknown) => {
      if (!isRecord(row)) return []
      const { end, sum } = row
      if (typeof end !== 'number' || (typeof sum !== 'number' && sum !== null)) return []
      return reading(end, sum)
    })
    const first = readings.findLastIndex((r) => r.at <= w.start)
    const after = readings.findIndex((r) => r.at > w.end)
    const near = readings.slice(Math.max(first, 0), after < 0 ? undefined : after + 1)
    return first < 0 ? [reading(w.start, null), ...near] : near
  })
}

/** Observations in time order. Each role starts with its state at `w.start`, or with a null. */
export async function readHistory(ha: Reader, items: Item[], w: Window): Promise<Observation[]> {
  const {
    grid = [],
    measured = [],
    plain = [],
  } = Object.groupBy(items, (item) => {
    const { kind } = roleOf(item)
    return kind === 'grid' ? kind : withUnit.includes(kind) ? 'measured' : 'plain'
  })
  const parts = await Promise.all([
    readStates(ha, plain, w, false),
    // An old value can have another unit than the present one. Attributes make the reply larger.
    readStates(ha, measured, w, true),
    readEnergy(ha, grid, w),
  ])
  return parts.flat().sort((a, b) => a.at - b.at)
}
