import { Database } from 'node:sqlite'
import { needs, split, withoutStream } from './catalogue.ts'
import type { Inventory, Item } from './ha.ts'
import type { Fact, Quality } from './measure.ts'
import { confirm, needOf, restartedScopes, scopeOf, type Confirmed } from './selection.ts'
import { localDate, type Window } from './time.ts'

declare module 'node:sqlite' {
  // Node 26.11 renamed DatabaseSync to Database. @types/node does not know the new name yet.
  class Database extends DatabaseSync {}
}

/** `start` is the first local date that the version may measure, or empty for no limit. */
export type Version = { version: number; start: string }

export type Selection = {
  items: Confirmed[]
  /** Story ids with their scope, such as `presence:office`. */
  ids: string[]
  /** By `scopeOf` a role. */
  versions: Record<string, Version>
  /** Roles of items that Home Assistant no longer has. Another item can have the same entity id. */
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
  /** While `connecting`, no try ended since the collection began. */
  state: 'idle' | 'connecting' | 'collecting' | 'paused' | 'offline'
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
  /**
   * Removes the stories, their facts that no other selected story reads, and the items without a
   * use. All in one transaction.
   */
  deleteStories: (ids: string[]) => void
  /**
   * The stories that are not selected, but have all their facts stored, and at least one of them is
   * read by no selected story.
   */
  removed: () => string[]
  /** The newest mapping version with a fact, by metric. */
  newestVersions: () => Map<string, number>
  /** Deletes everything, also from the free space of the file. */
  reset: () => void

  /** Whether there is something to collect, and no pause. */
  active: () => boolean
  /**
   * The collector keeps this. It does not survive a restart. Null means that no try to connect ended
   * since the collection began.
   */
  connected: boolean | null
  finishImport: (at: number, failedDates: string[]) => void
  status: () => Status
  /** Runs after each owner action. Returns a function that removes the listener. */
  onChange: (listener: () => void) => () => void
  close: () => void
}

const SCHEMA = 1

export const factKey = (f: Fact) => `${f.metric} ${f.mappingVersion} ${f.date}`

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
    review: old.review.filter((role) => items.some((i) => i.role === role)),
  }
}

export function planOf({ items, ids, versions, review }: Selection): Plan {
  const all = ids.map(needOf)
  const roles = new Set(all.flatMap((n) => n.roles))
  const needed = items.filter((i) => roles.has(withoutStream(i.role)))
  return {
    items: needed,
    // Without a registry id, the entity id is the whole identity, so it can return later.
    readable: needed.filter((i) => i.registryId === null || !review.includes(i.role)),
    metrics: new Set(all.flatMap((n) => n.facts)),
    versions,
  }
}

/** By the rule of `Store.removed`. A selected story has no fact that no selected story reads. */
function removedFrom(selection: Selection, stored: string[]): string[] {
  const kept = planOf(selection).metrics
  const scopes = [...new Set(stored.map((metric) => split(metric)[1]))]
  const all = Object.keys(needs).flatMap((story) => scopes.map((scope) => story + scope))
  return all.filter((id) => {
    const own = needOf(id).facts
    return own.every((metric) => stored.includes(metric)) && own.some((metric) => !kept.has(metric))
  })
}

/** `today` is null while no collector ever ran, so while there is nothing to keep apart. */
function revise(old: Selection, items: Confirmed[], today: Temporal.PlainDate | null) {
  const versions = { ...old.versions }
  const restarted = restartedScopes(old.items, items)
  for (const scope of new Set([...old.items, ...items].map((i) => scopeOf(i.role)))) {
    const current = versions[scope] ?? { version: 1, start: '' }
    versions[scope] = current
    // A version that starts tomorrow has no facts yet, so it can still change.
    if (restarted.has(scope) && today && current.start <= today.toString())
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
  const isUnderReview = (i: Confirmed) => old.review.includes(i.role)
  // A manual inventory has no registry ids, but the known one still follows a rename. The id of a
  // lost item would make its replacement lost too.
  const known = new Map(old.items.filter((i) => !isUnderReview(i)).map((i) => [i.id, i.registryId]))
  const chosen = confirm(items)
  for (const item of chosen) item.registryId ??= known.get(item.id) ?? null
  ids.forEach(needOf)
  const lost = old.items.filter(isUnderReview)
  const isLost = (a: Item) => lost.some((b) => a.id === b.id && a.registryId === b.registryId)
  return {
    items: chosen,
    ids: [...new Set(ids)],
    versions: revise(old, chosen, today),
    review: chosen.filter(isLost).map((i) => i.role),
  }
}

/** The present entity of a stored item. A stranger can have its old entity id. */
export const entityOf = (item: Item, { mode, items }: Inventory) =>
  mode === 'registry' && item.registryId !== null
    ? items.find((i) => i.registryId === item.registryId)
    : items.find((i) => i.id === item.id)

function match(old: Selection, inventory: Inventory): Selection {
  const review: string[] = []
  const current = old.items.map((item) => {
    const found = entityOf(item, inventory)
    if (found) return { ...item, id: found.id }
    review.push(item.role)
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
    // A large sort would need a temporary folder, and the container is read-only.
    db.exec('PRAGMA temp_store = MEMORY')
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
  const newest = db.prepare('SELECT metric, max(version) AS version FROM facts GROUP BY metric')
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
    newest: () => new Map(newest.all().map((row) => [row.metric as string, row.version as number])),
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
  const selection = (): Selection => {
    const stored = get('selection', none)
    // An earlier version stored entity ids. The next inventory replaces this list.
    const isLost = (i: Confirmed) => stored.review.some((name) => name === i.role || name === i.id)
    return { ...stored, review: stored.items.filter(isLost).map((i) => i.role) }
  }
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
    deleteStories: (ids) => {
      const own = ids.flatMap((id) => needOf(id).facts)
      const old = selection()
      const next = { ...old, ids: old.ids.filter((id) => !ids.includes(id)) }
      const kept = planOf(next).metrics
      transact(db, () => {
        for (const metric of own) if (!kept.has(metric)) facts.remove(metric)
        set('selection', prune(next, [...facts.newest().keys()]))
      })
      changed()
    },
    removed: () => removedFrom(selection(), [...facts.newest().keys()]),
    newestVersions: facts.newest,
    reset: () => {
      transact(db, () => db.exec('DELETE FROM facts; DELETE FROM state;'))
      changed()
      db.exec('VACUUM')
    },

    active,
    connected: null,
    finishImport: (at, failed) => set('import', { at: failed.length ? imported().at : at, failed }),
    status: () => {
      const last = imported()
      const { connected } = store
      const running = connected === null ? 'connecting' : connected ? 'collecting' : 'offline'
      const { items, review } = selection()
      return {
        state: paused() ? 'paused' : active() ? running : 'idle',
        lastCheck: iso(store.checkpoint()),
        lastImport: iso(last.at),
        earliest: facts.earliest(),
        failedDates: last.failed,
        review: items.filter((i) => review.includes(i.role)).map((i) => i.id),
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
