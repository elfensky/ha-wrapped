import { split } from './catalogue.ts'
import { WrongToken, type Inventory, type Source } from './ha.ts'
import { stepCycle, type CycleState, type Observation, type Profile } from './measure.ts'
import { factsFor, importHistory, isGrid, YEARS } from './reconcile.ts'
import type { Confirmed } from './selection.ts'
import { planOf, type Store } from './store.ts'
import { bins } from './time.ts'

export { streak } from './stories.ts'

export type Clock = {
  now: () => number
  /** Repeats `run`, and returns a function that stops it. */
  every: (ms: number, run: () => void) => () => void
}

const systemClock: Clock = {
  now: Date.now,
  every: (ms, run) => {
    const timer = setInterval(run, ms)
    return () => clearInterval(timer)
  },
}

const TICK = 30_000
/** Ticks between two looks for entities that are gone or unknown. */
const SEARCH = 10
/** Ticks until the next try with a rejected token, because each one is a failed login: one hour. */
const REJECTED = 120
/** A longer silence of this process proves nothing, such as a sleeping host or a corrected clock. */
const STALL = 5 * 60_000
const DAY = 86_400_000
const DAILY = Temporal.PlainTime.from('03:15')
/** shortcut: remembers this many events, raise it if Home Assistant ever repeats older ones. */
const REMEMBERED = 10_000

type Track = {
  item: Confirmed
  /** The entity to accept events of, or null when the item cannot be read. */
  source: string | null
  events: Observation[]
  /** Still waits for its snapshot. */
  fresh: boolean
}

/** The readings that bring a plug profile back to its present phase, then the latest one. */
function plugCarry(events: Observation[], profile: Profile): Observation[] {
  let state: CycleState = { phase: 'unknown', since: 0 }
  // A quiet reading, then the start of the run, then its possible end.
  let marks: Observation[] = []
  for (const e of events) {
    const before = stepCycle(state, profile, e.at).state
    const watts = typeof e.value === 'number' ? e.value : null
    state = stepCycle(state, profile, e.at, watts).state
    if (state.phase === before.phase) continue
    const kept = { unknown: 0, settling: 0, idle: 1, starting: 1, running: 2, finishing: 2 }
    marks = marks.slice(0, kept[state.phase])
    if (state.phase !== 'idle' && state.phase !== 'running') marks.push(e)
  }
  return marks
}

/** What measure.ts needs of past observations to continue. */
function carry({ item, events }: Track): Observation[] {
  const [kind] = split(item.role)
  const latest = events.at(-1)!
  let marks: Observation[] = []
  if (kind === 'plug' && item.profile) marks = plugCarry(events, item.profile)
  if (kind === 'cycle') marks = events.filter((e) => e.value !== 'running').slice(-1)
  return marks.includes(latest) ? marks : [...marks, latest]
}

/** The track of an item after a new selection. An item that stays keeps its evidence. */
function trackOf(item: Confirmed, source: string | null, now: number, old?: Track): Track {
  if (old?.source === source) return { ...old, item }
  const unknown = { at: now, role: item.role, value: null, id: 'unknown' }
  return { item, source, events: [unknown], fresh: true }
}

/** Where new evidence starts. After a small step back of the clock, it does not repeat time. */
function resumeAt(db: Store, now: number): number {
  const measured = db.checkpoint() ?? 0
  return measured > now && measured - now < DAY ? measured : now
}

/** Keeps one watch. The one before it ends when the new one has its snapshot, so no event is lost. */
function watcher(
  source: Source,
  receive: (entity: string, o: Observation) => void,
  gone: (entity: string, at: number | null) => void,
) {
  let watched = '[]'
  const running: { stop: () => void }[] = []
  /** `again` also replaces a watch of the same items, for new snapshots. */
  return (items: Confirmed[], again: boolean) => {
    const key = JSON.stringify(items.map((i) => [i.id, i.role, i.unit]))
    if (key === watched && !again) return
    watched = key
    const own = { stop: () => {} }
    running.push(own)
    const endOlder = () => {
      for (const { stop } of running.splice(0, running.indexOf(own))) stop()
    }
    if (!items.length) return endOlder()
    const entities = new Map(items.map((i) => [i.role, i.id]))
    const waiting = new Set(entities.keys())
    const emit = (o: Observation) => {
      // An event that both watches deliver has one id.
      receive(entities.get(o.role)!, o)
      if (waiting.delete(o.role) && !waiting.size) endOlder()
    }
    own.stop = source.watch(items, emit, gone)
  }
}

/** Follows which entities the selected items are now. `update` applies each result. */
function matcher(
  source: Source,
  db: Store,
  ended: () => boolean,
  update: (again: boolean) => void,
) {
  /** Until a newer inventory was matched, the ids of these can belong to other entities. */
  const removed = new Set<string>()
  let removals = 0
  let searching: Promise<boolean> | null = null

  const matchFresh = async () => {
    for (;;) {
      const before = removals
      // A slow inventory is no reason to end the evidence. The next check finds a lost connection.
      const inventory = await source.inventory().catch(() => null)
      if (!inventory || ended()) return false
      db.matchInventory(inventory)
      // An entity that was removed during the wait can still be in this inventory.
      const isNew = removals === before
      const again = isNew && removed.size > 0
      if (isNew) removed.clear()
      // Also without a change here, because the wizard can have matched this inventory before.
      update(again)
      if (isNew) return true
    }
  }
  return {
    removed,
    remove: (entity: string) => {
      removals++
      removed.add(entity)
    },
    /** Returns false when Home Assistant does not give its entities. */
    search: () =>
      (searching ??= matchFresh().finally(() => {
        searching = null
      })),
  }
}

/**
 * The live evidence of one connection, from the first `update` on. An error of `check` means that the
 * evidence ended.
 */
function follow(source: Source, db: Store, clock: Clock) {
  const { zone } = source.info
  const tracks = new Map<string, Track>()
  const seen = new Set<string>()
  let plan = planOf(db.selection())
  let checkpoint = resumeAt(db, clock.now())
  let ended = false

  const advance = (end: number) => {
    if (end <= checkpoint) return
    const events = [...tracks.values()].flatMap((t) => t.events)
    const days = bins({ start: checkpoint, end, zone, period: 'month' })
    db.addLive(
      days.flatMap((w) => factsFor(plan, w, events)),
      end,
    )
    checkpoint = end
    for (const track of tracks.values()) track.events = carry(track)
  }

  /** For a handler of the source, which ends the connection after an error, but hides the reason. */
  const commit = (end: number) => {
    try {
      advance(end)
    } catch (error) {
      console.warn(`Storing live evidence failed: ${reason(error)}`)
      throw error
    }
  }

  const receive = (entity: string, { role, value, at, id }: Observation) => {
    const track = tracks.get(role)
    const key = `${role} ${id}`
    // A role that returns gets the snapshot that it had before.
    if (ended || track?.source !== entity || (!track.fresh && seen.has(key))) return
    seen.add(key)
    if (seen.size > REMEMBERED) seen.delete(seen.values().next().value!)
    const now = clock.now()
    if (now - checkpoint > STALL) return // The next check ends this session.
    const time = Math.max(checkpoint, track.fresh ? now : Math.min(at, now))
    // An unchanged state repeats its old id after a gap, so a snapshot gets its own.
    track.events.push({ role, value, at: time, id: track.fresh ? `snapshot@${time}` : id })
    track.fresh = false
    // One millisecond more commits the event itself, so a crash cannot lose it.
    commit(Math.max(now, time + 1))
  }

  const gone = (entity: string, at: number | null) => {
    // Without a registry id, the entity id is the whole identity, so there is nothing to compare.
    if (ended || !plan.items.some((i) => i.id === entity && i.registryId !== null)) return
    const now = clock.now()
    const isProven = now - checkpoint <= STALL
    // The update clears the track, and the entity was there until its removal.
    if (isProven && at !== null) commit(Math.min(at, now))
    remove(entity)
    update()
    // The others were there until now.
    if (isProven) commit(now)
    // After an error the entity stays in `removed`, so the next check tries again and reports it.
    search().catch(() => {})
  }

  const watch = watcher(source, receive, gone)
  const { removed, remove, search } = matcher(
    source,
    db,
    () => ended,
    (again) => update(again),
  )

  /** Applies the selection. */
  const update = (again = false) => {
    plan = planOf(db.selection())
    const live = plan.items.filter((i) => !isGrid(i))
    const readable = live.filter((i) => plan.readable.includes(i))
    const roles = new Set(live.map((i) => i.role))
    for (const role of tracks.keys()) if (!roles.has(role)) tracks.delete(role)
    for (const item of live) {
      const entity = readable.includes(item) && !removed.has(item.id) ? item.id : null
      tracks.set(item.role, trackOf(item, entity, checkpoint, tracks.get(item.role)))
    }
    // Also the removed ones, because only the watch tells whether one is removed again.
    watch(readable, again)
  }

  return {
    source,
    update: () => update(),
    search,
    check: async (thorough: boolean) => {
      const now = clock.now()
      if (now - checkpoint > STALL || checkpoint - now > DAY)
        throw new Error('The clock or this process stood still')
      await source.ping()
      if (ended) return
      // Everything before the ping was sent has arrived. The time after it is not proven yet.
      advance(now)
      const lost = [...tracks.values()].some((t) => t.events.at(-1)?.value === null)
      if (removed.size || (thorough && (lost || db.selection().review.length))) await search()
    },
    end: () => {
      ended = true
      source.close()
    },
  }
}

type Session = ReturnType<typeof follow>

/** Never waits, so no owner action can come between the reads and the session. */
function begin(source: Source, inventory: Inventory, db: Store, clock: Clock): Session {
  db.setZone(source.info.zone)
  db.matchInventory(inventory)
  const session = follow(source, db, clock)
  session.update()
  return session
}

/** Errors of a source and of SQLite are short, and hold no token or address. */
const reason = (error: unknown) => (error instanceof Error ? error.message : 'unknown error')

/** Logs one line per outage. */
function reporter(what: string) {
  let reported = false
  return {
    failed: (error: unknown) => {
      if (!reported) console.warn(`${what}: ${reason(error)}`)
      reported = true
    },
    recovered: () => {
      reported = false
    },
  }
}

/** The local date whose daily job may run, or empty before 03:15. */
function dueDate(db: Store, now: number): string {
  const zone = db.zone()
  if (!zone) return ''
  const local = Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(zone)
  return Temporal.PlainTime.compare(local, DAILY) < 0 ? '' : local.toPlainDate().toString()
}

/** Imports history at the start, after each owner action, and in the daily job. */
function importer(db: Store, clock: Clock) {
  let wanted = true
  let running = false
  let done = ''
  let revision = 0
  const { failed, recovered } = reporter('The history import failed')
  return {
    request: () => {
      revision++
      wanted = true
    },
    run: async ({ source, search }: Session, connected: () => boolean) => {
      if (running) return
      running = true
      try {
        const due = dueDate(db, clock.now())
        if (!wanted && (!due || done === due)) return
        const mine = revision
        wanted = false
        // The grid has no live evidence, so nothing else notices a rename of its meter.
        const listed = await search()
        // A pause or a stop closes the source, which is no failure.
        if (!connected()) return void (wanted = true)
        if (!listed) throw new Error('Home Assistant did not list its devices')
        const selected = JSON.stringify(db.selection())
        const current = () =>
          connected() && revision === mine && JSON.stringify(db.selection()) === selected
        if (current() && (await importHistory(source, db, clock.now(), current))) done = due
        else wanted = true
        recovered()
      } catch (error) {
        // The store failed, so the next check tries again.
        wanted = true
        failed(error)
      } finally {
        running = false
      }
    },
  }
}

/** Deletes facts that are too old, once per day. */
function expirer(db: Store, clock: Clock) {
  let done = ''
  return () => {
    const today = dueDate(db, clock.now())
    if (!today || done === today) return
    db.expire(Temporal.PlainDate.from(today).subtract({ years: YEARS }).toString())
    done = today
  }
}

/**
 * Collects until the returned function runs, or until `signal` aborts, also during the first
 * connection. Home Assistant can be offline at the start.
 */
export async function start(
  open: () => Promise<Source>,
  db: Store,
  clock: Clock = systemClock,
  signal?: AbortSignal,
): Promise<() => void> {
  let session = null as Session | null
  let busy = false
  let stopped = false
  let ticks = 0
  /** The first tick that may connect. */
  let nextTry = 0
  const history = importer(db, clock)
  const expire = expirer(db, clock)
  const { failed, recovered } = reporter('Collection stopped')

  const needed = () => !stopped && db.active()
  const end = () => {
    session?.end()
    session = null
    db.connected = null
  }
  const fail = (error: unknown) => {
    end()
    if (error instanceof WrongToken) nextTry = ticks + REJECTED
    try {
      if (!needed()) return // The owner knows about a pause.
    } catch {
      // The store itself fails, which needs a report.
    }
    db.connected = false
    failed(error)
  }

  const connect = async () => {
    const source = await open()
    try {
      const inventory = await source.inventory()
      // The owner can pause or stop during the wait.
      if (!needed()) return source.close()
      session = begin(source, inventory, db, clock)
    } catch (error) {
      source.close()
      throw error
    }
    db.connected = true
    recovered()
  }

  const tick = async () => {
    if (busy || stopped) return
    busy = true
    try {
      expire()
      if (!db.active()) return end()
      ticks++
      // The wizard can store a new zone, and a session dates by the one of its start.
      if (session && session.source.info.zone !== db.zone()) end()
      await session?.check(ticks % SEARCH === 0).catch(fail)
      if (!session && ticks >= nextTry && needed()) await connect()
      // The import runs beside the checks, because it can take long.
      const own = session
      if (own) void history.run(own, () => session === own)
    } catch (error) {
      fail(error)
    } finally {
      busy = false
    }
  }

  const removeListener = db.onChange(() => {
    history.request()
    nextTry = 0
    try {
      if (db.active()) session?.update()
      else end()
    } catch (error) {
      fail(error)
    }
    void tick()
  })
  const stopTimer = clock.every(TICK, () => void tick())
  // Every event and check is already committed, so nothing is left to write.
  const stop = () => {
    stopped = true
    stopTimer()
    removeListener()
    end()
  }
  signal?.addEventListener('abort', stop)
  await tick()
  return stop
}
