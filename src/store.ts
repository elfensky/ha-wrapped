import { Database } from 'node:sqlite'
import type { Inventory, Item } from './ha.ts'
import type { Fact, Profile, Quality } from './measure.ts'
import { localDate, type Window } from './time.ts'

declare module 'node:sqlite' {
  // Node 26.11 renamed DatabaseSync to Database. @types/node does not know the new name yet.
  class Database extends DatabaseSync {}
}

/** An item with its confirmed role. */
export type Confirmed = Item & { role: string }

/** `start` is the first local date that the version may measure, or empty for no limit. */
export type Version = { version: number; start: string }

export type Selection = {
  items: Confirmed[]
  /** Story ids with their scope, such as `presence:office`. */
  ids: string[]
  /** By `scopeOf` a role. */
  versions: Record<string, Version>
  /** Entity ids of items that Home Assistant no longer has. */
  review: string[]
}

/** What the selected stories need, and nothing else. */
export type Plan = {
  items: Confirmed[]
  /** The items that can be read. A missing registry entry may have a stranger under its old id. */
  readable: Confirmed[]
  metrics: Set<string>
  versions: Selection['versions']
}

export type Status = {
  state: 'idle' | 'collecting' | 'paused' | 'offline'
  /** ISO times. */
  lastCheck: string | null
  lastImport: string | null
  /** The first local date with a measured fact. */
  earliest: string | null
  failedDates: string[]
  /** Entity ids of selected items that need a new decision of the owner. */
  review: string[]
}

export type Store = {
  /** Stores history facts. They never replace live time, or history that measured more. */
  put: (...facts: Fact[]) => void
  /** Adds the live facts of a part of a day, and moves the checkpoint, in one transaction. */
  addLive: (facts: Fact[], checkpoint: number) => void
  read: (w: Window) => Fact[]
  /** Whether each measured fact is live, by `factKey`. */
  measured: () => Map<string, boolean>
  expire: (before: string) => void
  /** The end of the proven live time, in epoch milliseconds. */
  checkpoint: () => number | null

  saveSelection: (items: Item[], ids: string[]) => void
  selection: () => Selection
  /** Follows renamed entities, and marks lost ones for review. Returns whether anything changed. */
  matchInventory: (inventory: Inventory) => boolean
  setZone: (zone: string) => void
  zone: () => string | null

  pause: () => void
  resume: () => void
  /** Whether there was a pause at any moment of the window. */
  pausedIn: (w: Window) => boolean
  /** Removes a story, the facts that no other selected story reads, and the items without a use. */
  deleteStory: (id: string) => void
  /** Deletes everything, also from the free space of the file. */
  reset: () => void

  /** Whether there is something to collect, and no pause. */
  active: () => boolean
  /** The collector keeps this. It does not survive a restart. */
  connected: boolean
  finishImport: (at: number, failedDates: string[]) => void
  status: () => Status
  /** Runs after each owner action. Returns a function that removes the listener. */
  onChange: (listener: () => void) => () => void
  close: () => void
}

const SCHEMA = 1

type Need = { roles: string[]; facts: string[] }

const needs: Record<string, Need> = {
  presence: { roles: ['presence'], facts: ['presence'] },
  motionNights: { roles: ['motion'], facts: ['motionNights'] },
  grid: { roles: ['grid'], facts: ['grid'] },
  gridNight: { roles: ['grid'], facts: ['gridNight', 'grid'] },
  air: { roles: ['co2'], facts: ['air'] },
  airGap: { roles: ['co2', 'presence'], facts: ['airGap.occupied', 'airGap.clear'] },
  cycles: { roles: ['cycle', 'plug'], facts: ['cycles'] },
  doorbell: { roles: ['doorbell'], facts: ['doorbell'] },
  quiet: { roles: ['doorbell'], facts: ['doorbell'] },
  flap: { roles: ['flap'], facts: ['flap'] },
  flapNight: { roles: ['flap'], facts: ['flapNight', 'flap'] },
}

// '@' separates a version in a summary id.
const validRole =
  /^((presence|motion)(:[^:#@]+)?(#.+)?|(co2|grid|plug|cycle|doorbell|flap)(:[^:#@]+)?)$/

const withoutStream = (role: string) => role.replace(/#.*/, '')

/** The kind and the ':scope', which can be empty, of a role or a story id. */
export function split(name: string): [kind: string, scope: string] {
  const base = withoutStream(name)
  const [kind = ''] = base.split(':')
  return [kind, base.slice(kind.length)]
}

/**
 * The part of the mapping that shares a version. Roles without a scope have their own, except that
 * co2 reads presence, and a plug and a cycle feed the same fact.
 */
export function scopeOf(role: string): string {
  const [kind, scope] = split(role)
  return scope || ({ co2: 'presence', plug: 'cycle' }[kind] ?? kind)
}

export const factKey = (f: Fact) => `${f.metric} ${f.mappingVersion} ${f.date}`

function needOf(id: string): Need {
  const [story, scope] = split(id)
  const need = Object.hasOwn(needs, story) ? needs[story] : undefined
  // A summary id with a version is no story id. Without this check, it would match no fact.
  if (!need || /[#@]/.test(id)) throw new Error('Unknown story')
  return { roles: need.roles.map((r) => r + scope), facts: need.facts.map((f) => f + scope) }
}

/** The selection without items that no story needs and no stored fact came from. */
function prune(old: Selection, stored: string[]): Selection {
  const sources = stored.flatMap((metric) => {
    const [kind, scope] = split(metric)
    const readers = Object.values(needs).filter((n) => n.facts.includes(kind))
    return readers.flatMap((n) => n.roles.map((role) => role + scope))
  })
  const needed = new Set([...planOf(old).items.map((i) => i.role), ...sources].map(withoutStream))
  const items = old.items.filter((i) => needed.has(withoutStream(i.role)))
  // While facts of a removed item exist, its scope keeps the version, so new facts never join them.
  const used = new Set([...items.map((i) => i.role), ...sources].map(scopeOf))
  return {
    ...old,
    items,
    versions: Object.fromEntries(Object.entries(old.versions).filter(([scope]) => used.has(scope))),
    review: old.review.filter((id) => items.some((i) => i.id === id)),
  }
}

export function planOf({ items, ids, versions, review }: Selection): Plan {
  const all = ids.map(needOf)
  const roles = new Set(all.flatMap((n) => n.roles))
  const needed = items.filter((i) => roles.has(withoutStream(i.role)))
  return {
    items: needed,
    // Without a registry id, the entity id is the whole identity, so it can return later.
    readable: needed.filter((i) => i.registryId === null || !review.includes(i.id)),
    metrics: new Set(all.flatMap((n) => n.facts)),
    versions,
  }
}

/** The selected items with a role, reduced to what is stored. */
function confirm(items: Item[]): Confirmed[] {
  const chosen = items.flatMap((item): Confirmed[] => {
    const { id, registryId, area, label, kind, unit, role, profile } = item
    if (!role || item.selected === false) return []
    if (!validRole.test(role)) throw new Error('A selected item has no supported role')
    const { startWatts, idleWatts }: Partial<Profile> = profile ?? {}
    const known = profile ? { profile: { startWatts, idleWatts } as Profile } : {}
    return [{ id, registryId, area, label, kind, unit, role, ...known }]
  })
  if (new Set(chosen.map((i) => i.role)).size < chosen.length)
    throw new Error('Two selected items share one role')
  // A cycle state beats a plug profile, so the plug is no source of the count.
  const cycles = new Set(chosen.filter((i) => split(i.role)[0] === 'cycle').map((i) => i.role))
  return chosen.filter(
    (i) => split(i.role)[0] !== 'plug' || !cycles.has(`cycle${split(i.role)[1]}`),
  )
}

const sameEntity = (a: Item, b: Item) =>
  a.registryId && b.registryId ? a.registryId === b.registryId : a.id === b.id

const sameSource = (a: Confirmed, b: Confirmed) =>
  withoutStream(a.role) === withoutStream(b.role) &&
  sameEntity(a, b) &&
  JSON.stringify(a.profile) === JSON.stringify(b.profile)

/** A new source, or none, for a role that the scope already had. */
function remapped(before: Confirmed[], after: Confirmed[]): boolean {
  const roles = new Set(before.map((i) => withoutStream(i.role)))
  return (
    before.some((b) => !after.some((a) => sameSource(a, b))) ||
    after.some((a) => roles.has(withoutStream(a.role)) && !before.some((b) => sameSource(a, b)))
  )
}

/** `today` is null while no collector ever ran, so while there is nothing to keep apart. */
function revise(old: Selection, items: Confirmed[], today: Temporal.PlainDate | null) {
  const versions = { ...old.versions }
  const inScope = (list: Confirmed[], scope: string) =>
    list.filter((i) => scopeOf(i.role) === scope)
  for (const scope of new Set([...old.items, ...items].map((i) => scopeOf(i.role)))) {
    const current = versions[scope] ?? { version: 1, start: '' }
    const changed = remapped(inScope(old.items, scope), inScope(items, scope))
    versions[scope] = current
    // A version that starts tomorrow has no facts yet, so it can still change.
    if (changed && today && current.start <= today.toString())
      versions[scope] = { version: current.version + 1, start: today.add({ days: 1 }).toString() }
  }
  return versions
}

/** The selection after a save. An item that was under review stays so until it is replaced. */
function select(
  old: Selection,
  items: Item[],
  ids: string[],
  today: Temporal.PlainDate | null,
): Selection {
  // A manual inventory has no registry ids, but the known one still follows a rename.
  const known = new Map(old.items.map((i) => [i.id, i.registryId]))
  const chosen = confirm(items)
  for (const item of chosen) item.registryId ??= known.get(item.id) ?? null
  ids.forEach(needOf)
  const kept = chosen.filter((a) => old.items.some((b) => a.id === b.id && sameEntity(a, b)))
  return {
    items: chosen,
    ids: [...new Set(ids)],
    versions: revise(old, chosen, today),
    review: old.review.filter((id) => kept.some((i) => i.id === id)),
  }
}

function match(old: Selection, { mode, items }: Inventory): Selection {
  const registry = mode === 'registry'
  const review: string[] = []
  const current = old.items.map((item) => {
    const byRegistry = registry && item.registryId !== null
    const found = items.find((i) =>
      byRegistry ? i.registryId === item.registryId : i.id === item.id,
    )
    if (found) return { ...item, id: found.id }
    review.push(item.id)
    return item
  })
  return { ...old, items: current, review }
}

/** Later entries win over earlier ones. */
const qualities: Quality[] = ['missing', 'observed', 'estimated']

const add = (a: number | null, b: number | null) => (a === null || b === null ? (a ?? b) : a + b)

function merge(a: Fact, b: Fact): Fact {
  const nights = split(a.metric)[0] === 'motionNights' && a.numerator !== null
  return {
    ...a,
    numerator: nights ? Math.max(a.numerator!, b.numerator ?? 0) : add(a.numerator, b.numerator),
    denominator: add(a.denominator, b.denominator),
    validSeconds: a.validSeconds + b.validSeconds,
    expectedSeconds: a.expectedSeconds + b.expectedSeconds,
    quality: qualities[Math.max(qualities.indexOf(a.quality), qualities.indexOf(b.quality))]!,
  }
}

function openDatabase(path: string): Database {
  // The timeout lets a backup of the file finish.
  const db = new Database(path, { timeout: 5000 })
  try {
    const schema = db.prepare('PRAGMA user_version').get()?.user_version as number
    if (schema > SCHEMA)
      throw new Error(`The database has schema ${schema}, from a newer version than this one`)
    // Overwrites deleted rows, which SQLite otherwise leaves readable in the file.
    db.exec('PRAGMA secure_delete = ON')
    db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS facts (
        metric TEXT NOT NULL,
        version INTEGER NOT NULL,
        date TEXT NOT NULL,
        numerator REAL,
        denominator REAL,
        valid INTEGER NOT NULL,
        expected INTEGER NOT NULL,
        quality TEXT NOT NULL CHECK (quality IN ('observed', 'estimated', 'missing')),
        live INTEGER NOT NULL,
        PRIMARY KEY (metric, version, date)
      ) STRICT, WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
      PRAGMA user_version = ${SCHEMA};
      COMMIT;
    `)
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

const columns = `metric, version AS mappingVersion, date, numerator, denominator,
  valid AS validSeconds, expected AS expectedSeconds, quality`

function factTable(db: Database) {
  const insert = `INSERT INTO facts (metric, version, date, numerator, denominator, valid, expected,
    quality, live) VALUES (:metric, :mappingVersion, :date, :numerator, :denominator,
    :validSeconds, :expectedSeconds, :quality, :live)`
  const update = `ON CONFLICT DO UPDATE SET numerator = excluded.numerator,
    denominator = excluded.denominator, valid = excluded.valid, expected = excluded.expected,
    quality = excluded.quality, live = excluded.live`
  const write = db.prepare(`${insert} ${update}`)
  const fill = db.prepare(`${insert} ${update} WHERE excluded.numerator IS NOT NULL
    AND (facts.numerator IS NULL OR (NOT facts.live AND excluded.valid >= facts.valid))`)
  const find = db.prepare(`SELECT ${columns}, live FROM facts
    WHERE metric = ? AND version = ? AND date = ?`)
  const range = db.prepare(`SELECT ${columns} FROM facts WHERE date >= ? AND date <= ?
    ORDER BY date, metric, version`)
  const measured = db.prepare(`SELECT ${columns}, live FROM facts WHERE numerator IS NOT NULL`)
  const first = db.prepare('SELECT min(date) AS date FROM facts WHERE numerator IS NOT NULL')
  const metrics = db.prepare('SELECT DISTINCT metric FROM facts')
  const expire = db.prepare('DELETE FROM facts WHERE date < ?')
  const remove = db.prepare('DELETE FROM facts WHERE metric = ?')

  return {
    fill: (f: Fact) => void fill.run({ ...f, live: 0 }),
    add: (f: Fact) => {
      const found = find.get(f.metric, f.mappingVersion, f.date)
      if (!found) return void write.run({ ...f, live: 1 })
      const { live, ...row } = found
      // The two never add up, because they can describe the same time.
      if (live) write.run({ ...merge(row as Fact, f), live: 1 })
      else if (f.numerator !== null) write.run({ ...f, live: 1 })
    },
    // Rows have no prototype, and a Fact is a plain object.
    read: (from: string, to: string) => range.all(from, to).map((row) => ({ ...row }) as Fact),
    measured: () =>
      new Map(measured.all().map((row) => [factKey(row as Fact), row.live === 1] as const)),
    metrics: () => metrics.all().map((row) => row.metric as string),
    earliest: () => (first.get()?.date ?? null) as string | null,
    expire: (before: string) => void expire.run(before),
    remove: (metric: string) => void remove.run(metric),
  }
}

/** Small values by name, as JSON. */
function stateTable(db: Database) {
  const read = db.prepare('SELECT value FROM state WHERE key = ?')
  const write = db.prepare(`INSERT INTO state (key, value) VALUES (?, ?)
    ON CONFLICT DO UPDATE SET value = excluded.value`)
  return {
    get: <T>(key: string, fallback: T): T => {
      const row = read.get(key)
      return row ? (JSON.parse(row.value as string) as T) : fallback
    },
    set: (key: string, value: unknown) => void write.run(key, JSON.stringify(value)),
  }
}

/** The times at which the owner paused and resumed, in turn, in epoch milliseconds. */
function pauseLog({ get, set }: ReturnType<typeof stateTable>, now: () => number) {
  const times = () => get<number[]>('pauses', [])
  const paused = () => times().length % 2 === 1
  return {
    paused,
    /** Returns whether this changed anything. */
    setPaused: (value: boolean) => {
      if (paused() === value) return false
      set('pauses', [...times(), now()])
      return true
    },
    pausedIn: ({ start, end }: Window) =>
      times().some((t, i, all) => i % 2 === 0 && t < end && (all[i + 1] ?? Infinity) >= start),
  }
}

/** The selection, and its changes. Each returns whether it changed anything. */
function selectionTable({ get, set }: ReturnType<typeof stateTable>, now: () => number) {
  const none: Selection = { items: [], ids: [], versions: {}, review: [] }
  const selection = () => get('selection', none)
  const zone = () => get<string | null>('zone', null)
  const replace = (next: Selection) => {
    if (JSON.stringify(next) === JSON.stringify(selection())) return false
    set('selection', next)
    return true
  }
  return {
    selection,
    zone,
    save: (items: Item[], ids: string[]) => {
      const local = zone()
      return replace(select(selection(), items, ids, local ? localDate(now(), local) : null))
    },
    matchInventory: (inventory: Inventory) => replace(match(selection(), inventory)),
  }
}

function transact(db: Database, work: () => void) {
  db.exec('BEGIN IMMEDIATE')
  try {
    work()
    db.exec('COMMIT')
  } catch (error) {
    // SQLite itself rolls back after some errors, such as a full disk.
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}

type Imported = { at: number | null; failed: string[] }

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString())

export function openStore(path: string, now: () => number = Date.now): Store {
  const db = openDatabase(path)
  const facts = factTable(db)
  const table = stateTable(db)
  const { get, set } = table
  const { paused, setPaused, pausedIn } = pauseLog(table, now)
  const { selection, zone, save, matchInventory } = selectionTable(table, now)
  const listeners = new Set<() => void>()
  const changed = () => {
    for (const listener of listeners) listener()
  }
  const imported = () => get<Imported>('import', { at: null, failed: [] })
  const active = () => !paused() && planOf(selection()).items.length > 0

  const store: Store = {
    put: (...list) => transact(db, () => list.forEach(facts.fill)),
    addLive: (list, checkpoint) =>
      transact(db, () => {
        list.forEach(facts.add)
        set('checkpoint', checkpoint)
      }),
    read: (w) =>
      w.start < w.end
        ? facts.read(localDate(w.start, w.zone).toString(), localDate(w.end - 1, w.zone).toString())
        : [],
    measured: facts.measured,
    expire: facts.expire,
    checkpoint: () => get<number | null>('checkpoint', null),

    saveSelection: (items, ids) => void (save(items, ids) && changed()),
    selection,
    matchInventory,
    setZone: (zone) => set('zone', zone),
    zone,

    pause: () => void (setPaused(true) && changed()),
    resume: () => void (setPaused(false) && changed()),
    pausedIn,
    deleteStory: (id) => {
      const own = needOf(id).facts
      const old = selection()
      const next = { ...old, ids: old.ids.filter((i) => i !== id) }
      const kept = planOf(next).metrics
      transact(db, () => {
        for (const metric of own) if (!kept.has(metric)) facts.remove(metric)
        set('selection', prune(next, facts.metrics()))
      })
      changed()
    },
    reset: () => {
      transact(db, () => db.exec('DELETE FROM facts; DELETE FROM state;'))
      changed()
      db.exec('VACUUM')
    },

    active,
    connected: false,
    finishImport: (at, failed) => set('import', { at: failed.length ? imported().at : at, failed }),
    status: () => {
      const last = imported()
      const running = store.connected ? 'collecting' : 'offline'
      return {
        state: paused() ? 'paused' : active() ? running : 'idle',
        lastCheck: iso(store.checkpoint()),
        lastImport: iso(last.at),
        earliest: facts.earliest(),
        failedDates: last.failed,
        review: selection().review,
      }
    },
    onChange: (listener) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    close: () => db.close(),
  }
  return store
}
