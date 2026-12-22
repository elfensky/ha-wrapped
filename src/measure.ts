import { localDate, midnight, type Window } from './time.ts'

/**
 * One reading. `role` is `kind`, `kind:scope` or `kind:scope#stream`. The stream tells apart
 * several presence or motion sensors of one scope. A null value means unknown from `at` on.
 */
export type Observation = { at: number; role: string; value: number | string | null; id: string }

export type Quality = 'observed' | 'estimated' | 'missing'

/** Unrounded components of one local day. `numerator` is null when nothing was measured. */
export type Fact = {
  metric: string
  date: string
  mappingVersion: number
  numerator: number | null
  denominator: number | null
  validSeconds: number
  expectedSeconds: number
  quality: Quality
}

export type Profile = { startWatts: number; idleWatts: number }

/** `profiles` is keyed by plug scope, or by '' for a plug without one. */
export type ReduceOptions = {
  mappingVersion?: number
  profiles?: Record<string, Profile>
  estimated?: boolean
}

/** JSON-safe. `since` is when the phase began, in epoch milliseconds. */
export type CycleState = {
  phase: 'unknown' | 'settling' | 'idle' | 'starting' | 'running' | 'finishing'
  since: number
}

type Range = [from: number, to: number]
type Part = {
  id: string
  numerator: number
  denominator?: number
  valid: number
  expected?: number
  estimated?: boolean
}
type Context = {
  w: Window
  dayStart: number
  nightEnd: number
  dayEnd: number
  night: Range[]
  nightSeconds: number
  profiles: Record<string, Profile>
  /** Observations of a role without its stream, by stream. */
  roles: Map<string, Map<string, Observation[]>>
}

const HOUR = 3_600_000
const START_HOLD = 2 * 60_000
const IDLE_HOLD = 5 * 60_000

// Whole epoch seconds make durations integers that still sum exactly across sub-windows.
const second = (ms: number) => Math.floor(ms / 1000)

function union(ranges: Range[]): Range[] {
  const result: Range[] = []
  for (const [from, to] of ranges.toSorted((a, b) => a[0] - b[0])) {
    if (to <= from) continue
    const last = result.at(-1)
    if (last && from <= last[1]) last[1] = Math.max(last[1], to)
    else result.push([from, to])
  }
  return result
}

export const unionSeconds = (ranges: [number, number][]): number =>
  union(ranges).reduce((sum, [from, to]) => sum + to - from, 0)

/** Both inputs are sorted and free of overlap. */
function intersect(a: Range[], b: Range[]): Range[] {
  const result: Range[] = []
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    const [x, y] = [a[i]!, b[j]!]
    const from = Math.max(x[0], y[0])
    const to = Math.min(x[1], y[1])
    if (from < to) result.push([from, to])
    if (x[1] < y[1]) i++
    else j++
  }
  return result
}

export const round = (value: number) => Math.round(value * 10) / 10 + 0

export const percent = (part: number, whole: number) =>
  whole > 0 ? round((part / whole) * 100) : null

export const air = (below: number, valid: number, expected: number) => ({
  below: percent(below, valid),
  coverage: percent(valid, expected),
})

/** Local midnight to 05:00 wall time, which is four to six real hours. */
export const nightEndOf = (date: string, zone: string) =>
  Temporal.PlainDate.from(date).toZonedDateTime({ timeZone: zone, plainTime: '05:00' })
    .epochMilliseconds

/**
 * Advances a plug profile to `at`, then applies a reading. Omit `watts` when only time passed.
 * A run belongs to the day of `completedAt`, which can lie before `at`.
 */
export function stepCycle(
  state: CycleState,
  profile: Profile,
  at: number,
  watts?: number | null,
): { state: CycleState; completedAt: number | null } {
  let { phase, since } = state
  let completedAt: number | null = null
  if (phase === 'starting' && at - since >= START_HOLD) {
    phase = 'running'
    since += START_HOLD
  } else if ((phase === 'settling' || phase === 'finishing') && at - since >= IDLE_HOLD) {
    since += IDLE_HOLD
    if (phase === 'finishing') completedAt = since
    phase = 'idle'
  }
  if (watts !== undefined) {
    const next = nextPhase(phase, profile, watts)
    if (next !== phase) since = at
    phase = next
  }
  return { state: { phase, since }, completedAt }
}

function nextPhase(phase: CycleState['phase'], profile: Profile, watts: number | null) {
  if (watts === null) return 'unknown'
  const quiet = watts < profile.idleWatts
  switch (phase) {
    // After a gap a run may be under way, so only five quiet minutes prove idle.
    case 'unknown':
    case 'settling':
      return quiet ? 'settling' : 'unknown'
    case 'idle':
    case 'starting':
      return watts > profile.startWatts ? 'starting' : 'idle'
    case 'running':
    case 'finishing':
      return quiet ? 'finishing' : 'running'
  }
}

const numeric = (value: Observation['value']) =>
  typeof value === 'number' && Number.isFinite(value) ? value : null

/** The time in the window during which each accepted value was in force. */
function segments(
  events: Observation[],
  w: Window,
  accept: (value: Observation['value']) => boolean,
) {
  return events.flatMap(({ at, value }, i) => {
    const from = second(Math.max(at, w.start))
    const to = second(Math.min(events[i + 1]?.at ?? w.end, w.end))
    return from < to && accept(value) ? [{ range: [from, to] as Range, value }] : []
  })
}

const during = (events: Observation[], w: Window, ...values: string[]) =>
  union(segments(events, w, (v) => values.includes(v as string)).map((s) => s.range))

/** One stream that is on proves activity. Only all streams off prove its absence. */
function activity(streams: Map<string, Observation[]>, w: Window) {
  const all = [...streams.values()]
  return {
    on: union(all.flatMap((events) => during(events, w, 'on'))),
    off: all.map((events) => during(events, w, 'off')).reduce(intersect),
  }
}

function single(streams: Map<string, Observation[]>): Observation[] {
  const [events = [], ...rest] = streams.values()
  if (rest.length) throw new Error(`Role ${events[0]?.role} does not support several streams`)
  return events
}

const inWindow = (at: number, w: Window) => at >= w.start && at < w.end

type Reducer = (
  streams: Map<string, Observation[]>,
  context: Context,
  /** ':scope', or empty. */
  suffix: string,
) => Part[]

const presence: Reducer = (streams, { w }) => {
  const { on, off } = activity(streams, w)
  const occupied = unionSeconds(on)
  return [{ id: 'presence', numerator: occupied, valid: occupied + unionSeconds(off) }]
}

const motion: Reducer = (streams, { w, night, nightEnd, nightSeconds }) => {
  const { on, off } = activity(streams, w)
  const active = [...streams.values()]
    .flat()
    .some((e) => e.value === 'on' && inWindow(e.at, w) && e.at < nightEnd)
  const activeSeconds = unionSeconds(intersect(on, night))
  return [
    {
      id: 'motionNights',
      numerator: Number(active || activeSeconds > 0),
      valid: activeSeconds + unionSeconds(intersect(off, night)),
      expected: nightSeconds,
    },
  ]
}

const co2: Reducer = (streams, { w, roles }, suffix) => {
  const readings = segments(single(streams), w, (v) => numeric(v) !== null).map((s) => ({
    range: s.range,
    ppm: s.value as number,
  }))
  const valid = unionSeconds(readings.map((r) => r.range))
  const below = unionSeconds(readings.filter((r) => r.ppm < 1000).map((r) => r.range))
  const parts: Part[] = [{ id: 'air', numerator: below, denominator: valid, valid }]
  const room = roles.get(`presence${suffix}`)
  if (!room) return parts
  const { on, off } = activity(room, w)
  const weigh = (ranges: Range[]) => {
    let [weighted, seconds] = [0, 0]
    for (const { range, ppm } of readings) {
      const shared = unionSeconds(intersect([range], ranges))
      weighted += ppm * shared
      seconds += shared
    }
    return { numerator: weighted, denominator: seconds }
  }
  const [occupied, clear] = [weigh(on), weigh(off)]
  const paired = occupied.denominator + clear.denominator
  return [
    ...parts,
    { id: 'airGap.occupied', ...occupied, valid: paired },
    { id: 'airGap.clear', ...clear, valid: paired },
  ]
}

const grid: Reducer = (streams, { w, dayStart, nightEnd, dayEnd, night, nightSeconds }) => {
  const events = single(streams)
  const measured: Range[] = []
  const attributable: Range[] = []
  let [total, shareTotal, nightTotal] = [0, 0, 0]
  for (const [i, a] of events.entries()) {
    const next = events[i + 1]
    // Without a later reading nothing shows what the meter did.
    if (!next) continue
    const end = next.at
    if (end <= w.start || a.at >= w.end) continue
    const from = numeric(a.value)
    const to = numeric(next.value)
    if (from === null || to === null || to < from) continue
    const long = end - a.at > HOUR
    // The interval ends after this window: only its time up to midnight can count here.
    const open = end > w.end
    if (open && (long || w.end !== dayEnd)) continue
    if (long && a.at < dayStart) continue
    // Time follows the interval's end, so it can precede w.start but never the local day.
    const range: Range = [second(Math.max(a.at, dayStart)), second(Math.min(end, w.end))]
    const increment = open ? 0 : to - from
    measured.push(range)
    total += increment
    // An hour of Home Assistant can cross a border of the night, because zones exist with half hours.
    if (a.at < dayStart || (a.at < nightEnd && end > nightEnd)) continue
    attributable.push(range)
    shareTotal += increment
    if (end <= nightEnd) nightTotal += increment
  }
  return [
    { id: 'grid', numerator: total, valid: unionSeconds(measured) },
    {
      id: 'gridNight',
      numerator: nightTotal,
      denominator: shareTotal,
      valid: unionSeconds(intersect(union(attributable), night)),
      expected: nightSeconds,
    },
  ]
}

const cycle: Reducer = (streams, { w }) => {
  const events = single(streams)
  let state: 'unknown' | 'idle' | 'running' = 'unknown'
  let runs = 0
  for (const { at, value } of events) {
    if (value === null) state = 'unknown'
    else if (value === 'running') state = state === 'unknown' ? 'unknown' : 'running'
    else {
      if (state === 'running' && inWindow(at, w)) runs++
      state = 'idle'
    }
  }
  const known = segments(events, w, (v) => v !== null).map((s) => s.range)
  return [{ id: 'cycles', numerator: runs, valid: unionSeconds(known) }]
}

const plug: Reducer = (streams, { w, roles, profiles }, suffix) => {
  const profile = profiles[suffix.slice(1)]
  if (!profile || roles.has(`cycle${suffix}`)) return []
  const events = single(streams)
  let state: CycleState = { phase: 'unknown', since: 0 }
  let runs = 0
  const advance = (at: number, watts?: number | null) => {
    const step = stepCycle(state, profile, at, watts)
    state = step.state
    if (step.completedAt !== null && inWindow(step.completedAt, w)) runs++
  }
  for (const e of events) if (e.at < w.end) advance(e.at, numeric(e.value))
  advance(w.end)
  const known = segments(events, w, (v) => numeric(v) !== null).map((s) => s.range)
  return [{ id: 'cycles', numerator: runs, valid: unionSeconds(known), estimated: true }]
}

const doorbell: Reducer = (streams, { w }) => {
  const events = single(streams)
  return [
    {
      id: 'doorbell',
      numerator: events.filter((e) => e.value === 'press' && inWindow(e.at, w)).length,
      valid: unionSeconds(during(events, w, 'press', 'available')),
    },
  ]
}

const flap: Reducer = (streams, { w, night, nightEnd, nightSeconds }) => {
  const events = single(streams)
  const openings = events.filter(
    (e, i) => e.value === 'on' && events[i - 1]?.value === 'off' && inWindow(e.at, w),
  )
  const known = during(events, w, 'on', 'off')
  return [
    { id: 'flap', numerator: openings.length, valid: unionSeconds(known) },
    {
      id: 'flapNight',
      numerator: openings.filter((e) => e.at < nightEnd).length,
      denominator: openings.length,
      valid: unionSeconds(intersect(known, night)),
      expected: nightSeconds,
    },
  ]
}

const reducers: Record<string, Reducer> = {
  presence,
  motion,
  co2,
  grid,
  cycle,
  plug,
  doorbell,
  flap,
}

/** Drops repeated event ids within a role. */
function byRole(events: Observation[]): Context['roles'] {
  const roles: Context['roles'] = new Map()
  const seen = new Set<string>()
  for (const event of events) {
    const key = JSON.stringify([event.role, event.id])
    if (seen.has(key)) continue
    seen.add(key)
    const [role = '', stream = ''] = event.role.split('#')
    const streams = roles.get(role) ?? new Map<string, Observation[]>()
    roles.set(role, streams)
    const list = streams.get(stream)
    if (list) list.push(event)
    else streams.set(stream, [event])
  }
  return roles
}

/**
 * Facts for one local day, or for a part of it. Events are in time order and include the state
 * in force before `w.start`, with a null for a role whose state is unknown. A role without any
 * observation gets no fact. The components of adjacent parts sum to those of the whole day,
 * except `motionNights`, which merges by maximum. Energy counts readings up to and including
 * `w.end`, and needs the next reading after it to measure the time up to midnight. Everything else
 * ends before `w.end`.
 */
export function reduceDay(w: Window, events: Observation[], options: ReduceOptions = {}): Fact[] {
  const { mappingVersion = 1, profiles = {}, estimated = false } = options
  const day = localDate(w.start, w.zone)
  const date = day.toString()
  const dayStart = midnight(day, w.zone)
  const end = nightEndOf(date, w.zone)
  const night = union([[second(w.start), second(Math.min(end, w.end))]])
  const context: Context = {
    w,
    dayStart,
    nightEnd: end,
    dayEnd: midnight(day.add({ days: 1 }), w.zone),
    // Energy time can precede a partial window, so its night starts with the day.
    night: [[second(dayStart), second(end)]],
    nightSeconds: unionSeconds(night),
    profiles,
    roles: byRole(events),
  }
  return [...context.roles].flatMap(([role, streams]) => {
    const [kind = ''] = role.split(':')
    const reducer = Object.hasOwn(reducers, kind) ? reducers[kind] : undefined
    if (!reducer) throw new Error(`Unknown role ${role}`)
    const suffix = role.slice(kind.length)
    return reducer(streams, context, suffix).map((part): Fact => {
      const measured = part.valid > 0 || part.numerator > 0
      const source = estimated || part.estimated ? 'estimated' : 'observed'
      return {
        metric: part.id + suffix,
        date,
        mappingVersion,
        numerator: measured ? part.numerator : null,
        denominator: part.denominator ?? null,
        validSeconds: part.valid,
        expectedSeconds: part.expected ?? second(w.end) - second(w.start),
        quality: measured ? source : 'missing',
      }
    })
  })
}
