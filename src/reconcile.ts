import { split } from './catalogue.ts'
import type { Source } from './ha.ts'
import { reduceDay, type Fact, type Observation } from './measure.ts'
import { scopeOf, type Confirmed } from './selection.ts'
import { factKey, planOf, type Plan, type Store } from './store.ts'
import { localDate, midnight, type Window } from './time.ts'

/** Facts older than this expire, and are never imported. */
export const YEARS = 10
/** Completed days that each import reads again, for late events. */
const RECENT = 7
/** Days in a row without any evidence that end the walk. */
const EMPTY = 7
/** Days per request of hourly statistics. */
const CHUNK = 90
/** A run that ends on a day can start on the day before. */
const RUN_LEAD = 12 * 3_600_000

export const isGrid = (item: Confirmed) => split(item.role)[0] === 'grid'

/** The facts that the plan needs from observations of one local day, or of a part of it. */
export function factsFor(
  { items, metrics, versions }: Plan,
  w: Window,
  events: Observation[],
  estimated = false,
): Fact[] {
  const date = localDate(w.start, w.zone).toString()
  return [...Map.groupBy(items, (i) => scopeOf(i.role))].flatMap(([scope, own]) => {
    const { version, start } = versions[scope]!
    if (date < start) return []
    const roles = new Set(own.map((i) => i.role))
    const profiles = Object.fromEntries(
      own.flatMap(({ role, profile }) => (profile ? [[split(role)[1].slice(1), profile]] : [])),
    )
    return reduceDay(
      w,
      events.filter((e) => roles.has(e.role)),
      { mappingVersion: version, profiles, estimated },
    ).filter((f) => metrics.has(f.metric))
  })
}

async function read(source: Source, items: Confirmed[], w: Window): Promise<Observation[]> {
  const runs = Map.groupBy(items, (i) => ['cycle', 'plug'].includes(split(i.role)[0]))
  const parts = [...runs].map(([lead, own]) =>
    source.history(own, lead ? { ...w, start: w.start - RUN_LEAD } : w),
  )
  return (await Promise.all(parts)).flat()
}

type Import = {
  source: Source
  db: Store
  plan: Plan
  today: Temporal.PlainDate
  failed: Set<string>
  /** False when the selection or the connection is no longer the one of this import. */
  current: () => boolean
}

/** Walks back from yesterday. Returns false when the import was cut off. */
async function walk(task: Import, items: Confirmed[], grid: boolean): Promise<boolean> {
  const { source, db, plan, today, failed, current } = task
  const { zone } = source.info
  const oldest = today.subtract({ years: YEARS })
  const known = db.measured()
  const unknown = items.map(({ role }) => ({ at: 0, role, value: null, id: 'unknown' }))
  const dayOf = (back: number): Window => {
    const date = today.subtract({ days: back })
    const end = midnight(date.add({ days: 1 }), zone)
    return { start: midnight(date, zone), end, zone, period: 'day' }
  }
  // Live time wins over history, so only a fact without it can gain from another look.
  const wanted = (w: Window, recent: boolean) =>
    factsFor(plan, w, unknown).some((f) =>
      recent ? known.get(factKey(f)) !== true : !known.has(factKey(f)),
    )

  let failures = 0
  let empty = 0
  const last = oldest.until(today).days
  for (let back = 1, size; back <= last; back += size) {
    const recent = back <= RECENT
    size = grid ? (recent ? RECENT : CHUNK) : 1
    const days = Array.from({ length: Math.min(size, last - back + 1) }, (_, i) => dayOf(back + i))
    // The owner did not want a record of a date with a pause.
    const open = days.filter((w) => !db.pausedIn(w) && wanted(w, recent))
    if (!open.length) {
      empty = 0
      continue
    }
    let events: Observation[]
    try {
      events = await read(source, items, { ...open[0]!, start: open.at(-1)!.start })
    } catch {
      const lost = await source.ping().then(
        () => false,
        () => true,
      )
      if (lost || !current()) return false
      for (const w of open) failed.add(localDate(w.start, zone).toString())
      // Home Assistant is there, but does not serve history. Do not ask for ten years of days.
      if (++failures >= (grid ? 2 : RECENT)) return true
      continue
    }
    if (!current()) return false
    const facts = open
      .flatMap((w) => factsFor(plan, w, events, !grid))
      .filter((f) => f.numerator !== null)
    db.put(...facts)
    failures = 0
    const nothing = grid ? !facts.length : events.every((e) => e.value === null)
    // A skipped day of the same request has evidence, or a pause.
    empty = nothing && open.length === days.length ? empty + days.length : 0
    if (empty >= EMPTY) return true
  }
  return true
}

/**
 * Imports the completed local days that lack live time. A failed day keeps its facts, and does not
 * stop the others. Returns false when the import was cut off, so that it must run again.
 */
export async function importHistory(
  source: Source,
  db: Store,
  now: number,
  current: () => boolean,
): Promise<boolean> {
  const plan = planOf(db.selection())
  const today = localDate(now, source.info.zone)
  const failed = new Set<string>()
  for (const grid of [false, true]) {
    const items = plan.readable.filter((i) => isGrid(i) === grid)
    const task = { source, db, plan: { ...plan, items }, today, failed, current }
    if (items.length && !(await walk(task, items, grid))) return false
  }
  db.finishImport(now, [...failed].sort())
  if (failed.size) console.warn(`The history import failed for ${failed.size} days`)
  return true
}
