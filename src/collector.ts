import type { Source } from './ha.ts'
import { stepCycle, type CycleState, type Observation, type Profile } from './measure.ts'
import { factsFor, importHistory, isGrid, YEARS } from './reconcile.ts'
import { planOf, split, type Confirmed, type Store } from './store.ts'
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
  let watched = '[]'
  let cancel = () => {}
  let replaced: (() => void)[] = []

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

  const receive = (entity: string, { role, value, at, id }: Observation) => {
    const track = tracks.get(role)
    const key = `${role} ${id}`
    if (ended || track?.source !== entity || seen.has(key)) return
    seen.add(key)
    if (seen.size > REMEMBERED) seen.delete(seen.values().next().value!)
    const now = clock.now()
    if (now - checkpoint > STALL) return // The next check ends this session.
    const time = Math.max(checkpoint, track.fresh ? now : Math.min(at, now))
    // An unchanged state repeats its old id after a gap, so a snapshot gets its own.
    track.events.push({ role, value, at: time, id: track.fresh ? `snapshot@${time}` : id })
    track.fresh = false
    // One millisecond more commits the event itself, so a crash cannot lose it.
    try {
      advance(Math.max(now, time + 1))
    } catch (error) {
      // The source ends the connection, and does not pass the reason on.
      console.warn(`Storing live evidence failed: ${reason(error)}`)
      throw error
    }
  }

  /** Applies the selection. */
  const update = () => {
    plan = planOf(db.selection())
    const live = plan.items.filter((i) => !isGrid(i))
    const readable = live.filter((i) => plan.readable.includes(i))
    const roles = new Set(live.map((i) => i.role))
    for (const role of tracks.keys()) if (!roles.has(role)) tracks.delete(role)
    for (const item of live) {
      const entity = readable.includes(item) ? item.id : null
      tracks.set(item.role, trackOf(item, entity, checkpoint, tracks.get(item.role)))
    }
    const key = JSON.stringify(readable.map((i) => [i.id, i.role, i.unit]))
    if (key === watched) return
    watched = key
    // The old watch goes on until the new one has its snapshot. Shared events have one id.
    replaced.push(cancel)
    const entities = new Map(readable.map((i) => [i.role, i.id]))
    const emit = (o: Observation) => receive(entities.get(o.role)!, o)
    cancel = readable.length ? source.watch(readable, emit) : () => {}
  }

  const search = async () => {
    // A slow inventory is no reason to end the evidence. The next check finds a lost connection.
    const inventory = await source.inventory().catch(() => null)
    if (inventory && !ended && db.matchInventory(inventory)) update()
  }

  return {
    source,
    update,
    check: async (thorough: boolean) => {
      const now = clock.now()
      if (now - checkpoint > STALL || checkpoint - now > DAY)
        throw new Error('The clock or this process stood still')
      const old = replaced
      replaced = []
      try {
        await source.ping()
      } finally {
        for (const stop of old) stop()
      }
      if (ended) return
      // Everything before the ping was sent has arrived. The time after it is not proven yet.
      advance(now)
      const lost = [...tracks.values()].some((t) => t.events.at(-1)?.value === null)
      if (thorough && (lost || db.selection().review.length)) await search()
    },
    end: () => {
      ended = true
      cancel()
      source.close()
    },
  }
}

type Session = ReturnType<typeof follow>

/** Errors of a source and of SQLite are short, and hold no token or address. */
const reason = (error: unknown) => (error instanceof Error ? error.message : 'unknown error')

async function connect(open: () => Promise<Source>) {
  const source = await open()
  try {
    return { source, inventory: await source.inventory() }
  } catch (error) {
    source.close()
    throw error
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
  return {
    request: () => {
      revision++
      wanted = true
    },
    run: async (source: Source, connected: () => boolean) => {
      const due = dueDate(db, clock.now())
      if (running || (!wanted && (!due || done === due))) return
      const mine = revision
      running = true
      wanted = false
      try {
        const current = () => connected() && revision === mine
        if (await importHistory(source, db, clock.now(), current)) done = due
        else wanted = true
      } catch (error) {
        done = due
        console.warn(`The history import failed: ${reason(error)}`)
      } finally {
        running = false
      }
    },
  }
}

/** Collects until the returned function runs. Home Assistant can be offline at the start. */
export async function start(
  open: () => Promise<Source>,
  db: Store,
  clock: Clock = systemClock,
): Promise<() => void> {
  let session = null as Session | null
  let busy = false
  let stopped = false
  let reported = false
  let expired = ''
  let ticks = 0
  const history = importer(db, clock)

  const needed = () => !stopped && db.active()
  const end = () => {
    session?.end()
    session = null
    db.connected = false
  }
  const fail = (error: unknown) => {
    end()
    // One line per outage is enough, and none when the owner stopped the collection.
    if (!reported && needed()) console.warn(`Collection stopped: ${reason(error)}`)
    reported = true
  }

  const expire = () => {
    const today = dueDate(db, clock.now())
    if (!today || expired === today) return
    db.expire(Temporal.PlainDate.from(today).subtract({ years: YEARS }).toString())
    expired = today
  }

  const tick = async () => {
    if (busy || stopped) return
    busy = true
    try {
      expire()
      if (!db.active()) return end()
      ticks++
      await session?.check(ticks % SEARCH === 0).catch(fail)
      if (!session && needed()) {
        const { source, inventory } = await connect(open)
        // The owner can pause or stop during the wait.
        if (!needed()) return source.close()
        db.setZone(source.info.zone)
        db.matchInventory(inventory)
        session = follow(source, db, clock)
        session.update()
        db.connected = true
        reported = false
      }
      // The import runs beside the checks, because it can take long.
      const own = session
      if (own) void history.run(own.source, () => session === own)
    } catch (error) {
      fail(error)
    } finally {
      busy = false
    }
  }

  const removeListener = db.onChange(() => {
    history.request()
    try {
      if (db.active()) session?.update()
      else end()
    } catch (error) {
      fail(error)
    }
    void tick()
  })
  const stopTimer = clock.every(TICK, () => void tick())
  await tick()
  // Every event and check is already committed, so nothing is left to write.
  return () => {
    stopped = true
    stopTimer()
    removeListener()
    end()
  }
}
