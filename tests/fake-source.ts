import { start, type Clock } from '../src/collector.ts'
import type { Item, Kind, Source } from '../src/ha.ts'
import type { Fact, Observation } from '../src/measure.ts'
import { openStore, type Store } from '../src/store.ts'
import { midnight, type Window } from '../src/time.ts'
import { settle } from './fake-home.ts'

export const zone = 'Europe/Brussels'
export const MINUTE = 60_000
export const HOUR = 60 * MINUTE

/** Epoch milliseconds of a local time such as '2026-12-14T08:00'. */
export const at = (local: string) =>
  Temporal.PlainDateTime.from(local).toZonedDateTime(zone).epochMilliseconds

export function dayOf(date: string): Window {
  const day = Temporal.PlainDate.from(date)
  return {
    start: midnight(day, zone),
    end: midnight(day.add({ days: 1 }), zone),
    zone,
    period: 'day',
  }
}

export const sensor = (id: string, role: string | null, more: Partial<Item> = {}): Item => ({
  id,
  registryId: `reg-${id}`,
  area: 'Fictional area',
  label: id,
  kind: 'presence' as Kind,
  unit: null,
  role,
  ...more,
})

export const desk = sensor('binary_sensor.desk', 'presence:office')
export const bell = sensor('event.bell', 'doorbell')
export const meter = sensor('sensor.meter', 'grid', { unit: 'kWh' })
export const washer = sensor('sensor.washer', 'plug:washer', {
  unit: 'W',
  profile: { startWatts: 10, idleWatts: 5 },
})
export const dryer = sensor('sensor.dryer', 'cycle:dryer')

/** Runs its timers in order. Real time plays no part. */
export class FakeClock implements Clock {
  time: number
  timers = new Set<{ ms: number; next: number; run: () => void }>()
  constructor(local: string) {
    this.time = at(local)
  }
  now = () => this.time
  every = (ms: number, run: () => void) => {
    const timer = { ms, next: this.time + ms, run }
    this.timers.add(timer)
    return () => void this.timers.delete(timer)
  }
  async to(time: number | string) {
    const end = typeof time === 'string' ? at(time) : time
    for (;;) {
      const [timer] = [...this.timers].sort((a, b) => a.next - b.next)
      if (!timer || timer.next > end) break
      this.time = timer.next
      timer.next += timer.ms
      timer.run()
      await settle()
    }
    this.time = end
  }
}

type Value = Observation['value']
type Change = { at: number; id: string; value: Value }
type Watcher = {
  items: Item[]
  emit: (o: Observation) => void
  gone?: (entity: string, at: number | null) => void
}

/** A house with a recorder. It keeps the contract that `Source` documents. */
export class FakeHouse {
  clock: FakeClock
  online = true
  zone = zone
  inventory: Item[]
  mode: 'registry' | 'manual' = 'registry'
  log: Change[] = []
  /** Cumulative kWh by the end of each hour. */
  hours: Change[] = []
  /** The recorder has nothing before this time. */
  retained = -Infinity
  failing: (w: Window) => boolean = () => false
  opens = 0
  /** A new connection and a ping wait for this. */
  delay: Promise<void> | null = null
  /** The reply of an inventory waits for this, and fails with it. */
  look: () => Promise<void> = async () => {}
  /** The snapshot of an entity waits for this. */
  slow: (id: string) => Promise<void> = async () => {}
  requests: { ids: string[]; from: string; to: string }[] = []
  watched: string[][] = []
  watchers = new Set<Watcher>()
  connection = { alive: false }
  connections: { alive: boolean }[] = []

  constructor(clock: FakeClock, ...items: Item[]) {
    this.clock = clock
    this.inventory = items.map((item) => ({ ...item, role: undefined }))
  }

  open = async (): Promise<Source> => {
    this.opens++
    await this.delay
    if (!this.online) throw new Error('The connection to Home Assistant is lost')
    const connection = { alive: true }
    this.connection = connection
    this.connections.push(connection)
    const check = async () => {
      if (!connection.alive) throw new Error('The connection to Home Assistant is lost')
    }
    return {
      info: { name: 'Fictional House', zone: this.zone },
      inventory: async () => {
        await check()
        const reply = { mode: this.mode, items: this.inventory }
        await this.look()
        await check()
        return reply
      },
      history: async (items, w) => {
        await check()
        const day = (ms: number) =>
          Temporal.Instant.fromEpochMilliseconds(ms)
            .toZonedDateTimeISO(zone)
            .toPlainDateTime()
            .toString({ smallestUnit: 'minute' })
        this.requests.push({ ids: items.map((i) => i.id), from: day(w.start), to: day(w.end) })
        if (this.failing(w)) throw new Error('Home Assistant refused the history request (500)')
        return items.flatMap((i) => this.record(i, w)).sort((a, b) => a.at - b.at)
      },
      watch: (items, ...listeners) => this.watch(connection, items, ...listeners),
      ping: async () => {
        await this.delay
        await check()
      },
      close: () => this.end(connection),
    }
  }

  watch(
    connection: { alive: boolean },
    items: Item[],
    emit: Watcher['emit'],
    gone?: Watcher['gone'],
  ) {
    this.watched.push(items.map((i) => i.id))
    const watcher: Watcher = { items: [], emit, gone }
    let cancelled = false
    this.watchers.add(watcher)
    const snapshot = (item: Item) => {
      if (cancelled || !connection.alive) return
      watcher.items.push(item)
      const last = this.log.findLast((c) => c.id === item.id)
      const value = last?.value === 'press' ? 'available' : (last?.value ?? null)
      const time = last?.at ?? this.clock.time
      emit({ at: time, role: item.role!, value, id: `${item.id}@${time}` })
    }
    for (const item of items) void this.slow(item.id).then(() => snapshot(item))
    return () => {
      cancelled = true
      this.watchers.delete(watcher)
    }
  }

  end(connection = this.connection) {
    connection.alive = false
    if (connection === this.connection) this.watchers.clear()
  }

  /** Home Assistant stops, and stays away until `online` is true again. */
  drop() {
    this.online = false
    this.end()
  }

  set({ id }: Item, value: Value, time = this.clock.time) {
    this.log.push({ at: time, id, value })
    this.emit(id, { value, at: time, id: `${id}@${time}` })
  }

  /** Home Assistant deletes the entity, so another one can take its id. */
  remove(item: Item, time = this.clock.time) {
    for (const { items, gone } of [...this.watchers])
      if (items.some((i) => i.id === item.id)) gone?.(item.id, time)
    this.set(item, null, time)
    // An event has its own time, because the time is a part of its id.
    this.clock.time++
  }

  emit(id: string, observation: Omit<Observation, 'role'>) {
    for (const { items, emit } of [...this.watchers])
      for (const item of items) if (item.id === id) emit({ ...observation, role: item.role! })
  }

  /** What the recorder knows from before the collector ran. */
  past({ id }: Item, changes: Record<string, Value>) {
    for (const [time, value] of Object.entries(changes)) this.log.push({ at: at(time), id, value })
  }

  /** One statistics row per hour that ends in (from, to], each adding `kwh`. */
  use({ id }: Item, from: string, to: string, kwh: number) {
    let sum = (this.hours.findLast((h) => h.id === id)?.value as number | undefined) ?? 100
    for (let end = at(from) + HOUR; end <= at(to); end += HOUR)
      this.hours.push({ id, at: end, value: (sum += kwh) })
  }

  private record(item: Item, w: Window): Observation[] {
    const { id, role } = item
    const make = (time: number, value: Value) => ({
      at: time,
      role: role!,
      value,
      id: `${id}@${time}`,
    })
    const grid = role!.startsWith('grid')
    const own = (grid ? this.hours : this.log).filter((c) => c.id === id && c.at >= this.retained)
    const before = own.findLast((c) => c.at <= w.start)
    const inside = own.filter((c) => c.at > w.start && (grid ? c.at <= w.end : c.at < w.end))
    const after = grid ? own.filter((c) => c.at > w.end).slice(0, 1) : []
    const first = before?.value === 'press' ? 'available' : (before?.value ?? null)
    return [
      make(grid ? (before?.at ?? w.start) : w.start, first),
      ...[...inside, ...after].map((c) => make(c.at, c.value)),
    ]
  }
}

/** A saved selection and a running collector. */
export async function collecting(local: string, items: Item[], ids: string[], path = ':memory:') {
  const clock = new FakeClock(local)
  const house = new FakeHouse(clock, ...items)
  const db = openStore(path, clock.now)
  db.saveSelection(items, ids)
  const run = () => start(house.open, db, clock)
  return { clock, house, db, run }
}

/** The facts of one local day by metric, or by `metric@version` after version 1. */
export const factsOn = (db: Store, date: string): Record<string, Fact> =>
  Object.fromEntries(
    db
      .read(dayOf(date))
      .map((f) => [f.metric + (f.mappingVersion > 1 ? `@${f.mappingVersion}` : ''), f]),
  )
