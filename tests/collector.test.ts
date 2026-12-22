import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Database } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { start, streak } from '../src/collector.ts'
import { WrongToken } from '../src/ha.ts'
import { reduceDay, type Observation } from '../src/measure.ts'
import { openStore } from '../src/store.ts'
import { FakeHome, iso, open, settle, state } from './fake-home.ts'
import {
  at,
  bell,
  collecting,
  dayOf,
  desk,
  dryer,
  factsOn,
  FakeClock,
  HOUR,
  MINUTE,
  sensor,
  washer,
} from './fake-source.ts'

const today = '2026-12-14'
const tomorrow = '2026-12-15'
const hours = (n: number) => n * 3600

const db = openStore(':memory:')
const w = dayOf(today)
const f = {
  metric: 'doorbell',
  date: today,
  mappingVersion: 1,
  numerator: 2,
  denominator: null,
  validSeconds: 86_400,
  expectedSeconds: 86_400,
  quality: 'observed' as const,
}

const office = () => collecting('2026-12-14T08:00', [desk], ['presence:office'])

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
})

it('Replaying a day keeps one fact', () => {
  db.put(f)
  db.put(f)
  expect(db.read(w)).toEqual([f])
})
it('An outage cannot count as silence', () => {
  expect(streak([0, null, 0])).toBe(1)
})
it('finds the longest run of zeros', () => {
  expect(streak([0, 0, 3, 0, 0, 0, null])).toBe(3)
  expect(streak([])).toBe(0)
})

describe('live evidence', () => {
  it('measures from the first snapshot to the last ping', async () => {
    const { clock, house, db, run } = await collecting(
      '2026-12-14T08:00',
      [desk, bell],
      ['presence:office', 'doorbell'],
    )
    house.past(desk, { '2026-12-14T06:00': 'on' })
    house.past(bell, { '2026-12-13T10:00': 'press' })
    const stop = await run()
    await clock.to('2026-12-14T09:00')
    house.set(desk, 'off')
    await clock.to('2026-12-14T10:00:10')
    stop()
    expect(factsOn(db, today)).toMatchObject({
      'presence:office': { numerator: hours(1), validSeconds: hours(2), quality: 'observed' },
      doorbell: { numerator: 0, validSeconds: hours(2) },
    })
    expect(db.status().lastCheck).toBe(new Date(at('2026-12-14T10:00')).toISOString())
    expect(console.warn).not.toHaveBeenCalled()
  })

  it('continues after a restart without a repeat, and leaves the time between unmeasured', async () => {
    const { clock, house, db, run } = await collecting('2026-12-14T08:00', [bell], ['doorbell'])
    house.past(bell, { '2026-12-14T07:00': 'press' })
    const stop = await run()
    await clock.to('2026-12-14T09:00')
    house.set(bell, 'press')
    await clock.to('2026-12-14T10:00')
    stop()
    await clock.to('2026-12-14T10:30')
    house.set(bell, 'press')
    await clock.to('2026-12-14T11:00')
    await run()
    await clock.to('2026-12-14T12:00')
    expect(factsOn(db, today).doorbell).toMatchObject({ numerator: 1, validSeconds: hours(3) })
  })

  it('ends coverage at the last good ping, and counts an unchanged state again', async () => {
    const { clock, house, db, run } = await office()
    house.past(desk, { '2026-12-14T07:00': 'on' })
    await run()
    await clock.to('2026-12-14T09:00:10')
    house.drop()
    await clock.to('2026-12-14T09:59:50')
    expect(factsOn(db, today)['presence:office']?.validSeconds).toBe(hours(1))
    expect(db.status()).toMatchObject({
      state: 'offline',
      lastCheck: new Date(at('2026-12-14T09:00')).toISOString(),
    })
    expect(console.warn).toHaveBeenCalledTimes(1)
    house.online = true
    await clock.to('2026-12-14T11:00')
    expect(factsOn(db, today)['presence:office']).toMatchObject({
      numerator: hours(2),
      validSeconds: hours(2),
    })
    expect(db.status().state).toBe('collecting')
  })

  it('does not take a run across a gap for a whole run', async () => {
    const { clock, house, db, run } = await collecting(
      '2026-12-14T08:00',
      [dryer, washer],
      ['cycles:dryer', 'cycles:washer'],
    )
    house.past(dryer, { '2026-12-14T07:00': 'idle' })
    house.past(washer, { '2026-12-14T07:00': 1 })
    await run()
    await clock.to('2026-12-14T09:00')
    house.set(dryer, 'running')
    house.set(washer, 500)
    await clock.to('2026-12-14T09:30')
    house.end()
    await clock.to('2026-12-14T10:00')
    house.set(dryer, 'idle')
    house.set(washer, 1)
    await clock.to('2026-12-14T11:00')
    expect(factsOn(db, today)).toMatchObject({
      'cycles:dryer': { numerator: 0 },
      'cycles:washer': { numerator: 0 },
    })
  })

  it('neither loses nor repeats an event when the process stops right after it', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'ha-wrapped-'))
    const path = join(folder, 'crash.db')
    const setup = await collecting('2026-12-14T08:00', [bell], ['doorbell'], path)
    const { clock, house, db, run } = setup
    house.past(bell, { '2026-12-14T07:00': 'press' })
    await run()
    await clock.to('2026-12-14T09:00:10')
    house.set(bell, 'press')
    clock.timers.clear()
    house.end()
    const after = openStore(path, clock.now)
    expect(factsOn(after, today).doorbell).toMatchObject({
      numerator: 1,
      validSeconds: hours(1) + 10,
    })
    await start(house.open, after, clock)
    await clock.to('2026-12-14T10:00:10')
    expect(factsOn(after, today).doorbell).toMatchObject({
      numerator: 1,
      validSeconds: hours(2) + 10,
    })
    db.close()
    after.close()
    rmSync(folder, { recursive: true })
  })

  it('ends at the last commit when the store fails, then recovers', async () => {
    const { clock, house, db, run } = await office()
    house.past(desk, { '2026-12-14T07:00': 'on' })
    await run()
    await clock.to('2026-12-14T09:00:10')
    vi.spyOn(db, 'addLive').mockImplementationOnce(() => {
      throw new Error('database or disk is full')
    })
    await clock.to('2026-12-14T10:00')
    expect(factsOn(db, today)['presence:office']?.validSeconds).toBe(hours(2) - 30)
    expect(console.warn).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['2026-12-14', 24],
    ['2026-03-29', 23],
    ['2026-10-25', 25],
  ])('covers all of %s, which has %i hours', async (date, length) => {
    const day = dayOf(date)
    const items = [desk, bell]
    const { clock, house, db, run } = await collecting(date, items, ['presence:office', 'quiet'])
    clock.time = day.start - HOUR - 7000
    house.log.push({ id: desk.id, at: clock.time - 1, value: 'off' })
    house.log.push({ id: bell.id, at: clock.time - 1, value: 'press' })
    await run()
    await clock.to(day.start - 1000)
    house.set(desk, 'on')
    await clock.to(day.end - HOUR)
    house.set(desk, 'off')
    await clock.to(day.end + HOUR)
    expect(factsOn(db, date)).toMatchObject({
      'presence:office': {
        numerator: hours(length - 1),
        validSeconds: hours(length),
        expectedSeconds: hours(length),
      },
      doorbell: { numerator: 0, validSeconds: hours(length), expectedSeconds: hours(length) },
    })
  })

  it('counts a run across midnight once, on the day it ends', async () => {
    const { clock, house, db, run } = await collecting(
      '2026-12-14T20:00',
      [washer, dryer],
      ['cycles:washer', 'cycles:dryer'],
    )
    house.past(washer, { '2026-12-14T19:00': 1 })
    house.past(dryer, { '2026-12-14T19:00': 'idle' })
    await run()
    await clock.to('2026-12-14T21:00')
    house.set(washer, 800)
    house.set(dryer, 'running')
    for (let i = 0; i < 90; i++) {
      await clock.to(clock.time + 107_000)
      house.set(washer, i % 7 ? 300 + i : 7)
    }
    // Five quiet minutes that end after midnight.
    await clock.to('2026-12-14T23:56')
    house.set(washer, 1)
    await clock.to('2026-12-15T00:10')
    house.set(dryer, 'idle')
    await clock.to('2026-12-15T02:00')
    const [first, second] = [factsOn(db, today), factsOn(db, tomorrow)]
    expect(first['cycles:washer']).toMatchObject({ numerator: 0, quality: 'estimated' })
    expect(second['cycles:washer']).toMatchObject({ numerator: 1, validSeconds: hours(2) })
    expect(first['cycles:dryer']).toMatchObject({ numerator: 0, quality: 'observed' })
    expect(second['cycles:dryer']).toMatchObject({ numerator: 1, validSeconds: hours(2) })
  })

  it.each([1, 2, 3, 4, 5, 6, 7, 8])(
    'carries enough of each reading to equal a whole-day reduction, seed %i',
    async (seed) => {
      let x = seed * 7919
      const random = (n: number) => (x = (x * 48_271) % 2_147_483_647) % n
      const air = sensor('sensor.air', 'co2:office', { unit: 'ppm' })
      const flap = sensor('binary_sensor.flap', 'flap')
      const items = [washer, dryer, desk, air, flap, bell]
      const ids = ['cycles:washer', 'cycles:dryer', 'presence:office', 'air:office']
      ids.push('airGap:office', 'flapNight', 'doorbell')
      const { clock, house, db, run } = await collecting('2026-12-14T18:00', items, ids)
      const values = [
        [0, 1, 2, 4, 7, 9, 12, 500, 900],
        ['idle', 'running', 'running', null],
        ['on', 'off', null],
        [600, 990, 1200, null],
        ['on', 'off'],
        ['press', 'available'],
      ]
      await run()
      const unknown = { at: clock.time, value: null, id: 'start' }
      const events: Observation[] = items.map((i) => ({ ...unknown, role: i.role! }))
      while (clock.time < at('2026-12-15T23:30')) {
        await clock.to(clock.time + 1 + random(random(4) ? 4 * MINUTE : 20 * MINUTE))
        const i = random(3) ? 0 : random(items.length)
        const value = values[i]![random(values[i]!.length)]!
        house.set(items[i]!, value)
        events.push({ at: clock.time, role: items[i]!.role!, value, id: `${events.length}` })
      }
      await clock.to('2026-12-16T00:01')
      const profiles = { washer: washer.profile! }
      const whole = reduceDay(dayOf(tomorrow), events, { profiles })
      const runs = whole.find((fact) => fact.metric === 'cycles:washer')
      expect(runs?.numerator).toBeGreaterThan(0)
      expect(db.read(dayOf(tomorrow))).toHaveLength(whole.length)
      expect(db.read(dayOf(tomorrow))).toEqual(expect.arrayContaining(whole))
    },
  )

  it('drops a repeated event, and places a late one at the checkpoint', async () => {
    const { clock, house, db, run } = await collecting(
      '2026-12-14T08:00',
      [bell, desk],
      ['doorbell', 'presence:office'],
    )
    house.past(bell, { '2026-12-14T07:00': 'press' })
    house.past(desk, { '2026-12-14T07:00': 'off' })
    await run()
    await clock.to('2026-12-14T09:00')
    const press = { value: 'press', at: clock.time - 5 * MINUTE, id: 'event.bell@late' }
    house.emit(bell.id, press)
    house.emit(bell.id, { ...press, id: 'event.bell@next' })
    await clock.to('2026-12-14T09:10')
    house.emit(bell.id, press)
    house.emit(desk.id, { value: 'on', at: clock.time + HOUR, id: 'desk@future' })
    await clock.to('2026-12-14T10:00')
    expect(factsOn(db, today)).toMatchObject({
      doorbell: { numerator: 2, validSeconds: hours(2) },
      'presence:office': { numerator: 50 * 60, validSeconds: hours(2) },
    })
  })

  it('proves only the time before a slow ping was sent', async () => {
    const { clock, house, db, run } = await office()
    await run()
    await clock.to('2026-12-14T08:59:59')
    const answer = Promise.withResolvers<void>()
    house.delay = answer.promise
    await clock.to('2026-12-14T09:00:08')
    answer.resolve()
    await settle()
    expect(db.checkpoint()).toBe(at('2026-12-14T09:00'))
  })

  it('does not trust time in which the process or its clock stood still', async () => {
    const { clock, house, db, run } = await office()
    house.past(desk, { '2026-12-14T07:00': 'on' })
    await run()
    await clock.to('2026-12-14T09:00')
    clock.time = at('2026-12-14T15:00')
    for (const timer of clock.timers) timer.next = clock.time + 1000
    house.set(desk, 'off')
    await clock.to('2026-12-14T16:00:01')
    expect(factsOn(db, today)['presence:office']).toMatchObject({
      numerator: hours(1),
      validSeconds: hours(2),
    })
  })

  it('does not measure the same time twice after the clock went back', async () => {
    const { clock, house, db, run } = await office()
    house.past(desk, { '2026-12-14T07:00': 'on' })
    const stop = await run()
    await clock.to('2026-12-14T10:00')
    stop()
    clock.time = at('2026-12-14T09:00')
    await run()
    await clock.to('2026-12-14T11:00')
    expect(factsOn(db, today)['presence:office']?.validSeconds).toBe(hours(3))
  })

  it('does not wait for a time that a wrong clock recorded in the far future', async () => {
    const { clock, house, db, run } = await office()
    house.past(desk, { '2026-12-14T07:00': 'on' })
    db.addLive([], at('2040-01-01T00:00'))
    await run()
    await clock.to('2026-12-14T09:00')
    expect(factsOn(db, today)['presence:office']?.validSeconds).toBe(hours(1))
  })
})

describe('a failing store', () => {
  /** Runs SQL from outside, so that the store of the collector really fails. */
  async function onDisk() {
    const folder = mkdtempSync(join(tmpdir(), 'ha-wrapped-'))
    const path = join(folder, 'failing.db')
    const setup = await collecting('2026-12-14T08:00', [desk], ['presence:office'], path)
    setup.house.past(desk, { '2026-12-14T07:00': 'on' })
    const other = new Database(path)
    onTestFinished(() => {
      other.close()
      setup.db.close()
      rmSync(folder, { recursive: true })
    })
    return { ...setup, sql: (text: string) => other.exec(text) }
  }
  const alive = (connections: { alive: boolean }[]) => connections.filter((c) => c.alive).length

  it('leaves no connection open when writes fail, and recovers', async () => {
    const { clock, house, db, run, sql } = await onDisk()
    sql(`CREATE TRIGGER full BEFORE INSERT ON state BEGIN SELECT RAISE(ABORT, 'disk full'); END`)
    const stop = await run()
    await clock.to('2026-12-14T09:00:10')
    expect([house.opens, alive(house.connections)]).toEqual([121, 0])
    expect(vi.mocked(console.warn).mock.calls).toEqual([['Collection stopped: disk full']])
    sql('DROP TRIGGER full')
    await clock.to('2026-12-14T10:00')
    expect(factsOn(db, today)['presence:office']?.validSeconds).toBe(hours(1) - 30)
    house.drop()
    await clock.to('2026-12-14T10:10')
    expect(console.warn).toHaveBeenCalledTimes(2)
    stop()
  })

  it('repeats an import that the store cut off, also before the daily job', async () => {
    const { clock, house, db, run } = await collecting(
      '2026-12-14T01:00',
      [desk],
      ['presence:office'],
    )
    house.past(desk, { '2026-12-12T07:00': 'on' })
    const put = vi.spyOn(db, 'put')
    const fail = () => {
      throw new Error('disk I/O error')
    }
    put.mockImplementationOnce(fail).mockImplementationOnce(fail)
    await run()
    await clock.to('2026-12-14T01:02')
    expect(factsOn(db, '2026-12-13')['presence:office']?.validSeconds).toBe(hours(24))
    expect(db.status()).toMatchObject({ state: 'collecting', failedDates: [] })
    expect(console.warn).toHaveBeenCalledTimes(1)
  })

  it('survives failing reads, and recovers', async () => {
    const { clock, house, db, run, sql } = await onDisk()
    const stop = await run()
    await clock.to('2026-12-14T09:00:10')
    sql('ALTER TABLE state RENAME TO away')
    await clock.to('2026-12-14T09:59:50')
    expect([alive(house.connections), db.connected]).toEqual([0, false])
    expect(console.warn).toHaveBeenCalledTimes(1)
    sql('ALTER TABLE away RENAME TO state')
    await clock.to('2026-12-14T11:00')
    expect(factsOn(db, today)['presence:office']?.validSeconds).toBe(hours(2))
    stop()
  })

  it.each(['active', 'zone', 'selection', 'measured', 'checkpoint'] as const)(
    'survives one failure of any read of %s',
    async (read) => {
      for (let nth = 0; nth < 6; nth++) {
        const { clock, house, db, run } = await office()
        house.past(desk, { '2026-12-12T07:00': 'on' })
        const real = db[read] as () => unknown
        let calls = 0
        vi.spyOn(db, read).mockImplementation((() => {
          if (calls++ === nth) throw new Error('disk I/O error')
          return real()
        }) as never)
        const stop = await run()
        await clock.to('2026-12-14T08:10')
        db.pause()
        db.resume()
        await settle()
        await clock.to('2026-12-14T09:00')
        expect([db.connected, alive(house.connections)]).toEqual([true, 1])
        expect(factsOn(db, '2026-12-13')['presence:office']?.validSeconds).toBe(hours(24))
        stop()
      }
    },
  )
})

describe('connection', () => {
  it('starts offline, and collects when Home Assistant appears', async () => {
    const { clock, house, db, run } = await office()
    house.past(desk, { '2026-12-14T07:00': 'on' })
    house.online = false
    await run()
    expect(db.status().state).toBe('offline')
    await clock.to('2026-12-14T09:00:10')
    expect(house.opens).toBe(121)
    expect(console.warn).toHaveBeenCalledTimes(1)
    house.online = true
    await clock.to('2026-12-14T10:00')
    expect(db.status().state).toBe('collecting')
    expect(factsOn(db, today)['presence:office']?.validSeconds).toBe(hours(1) - 30)
  })

  it('is connecting until the first try ends, and offline during each later one', async () => {
    const { clock, house, db, run } = await office()
    const [first, second] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
    house.online = false
    house.delay = first.promise
    const running = run()
    expect(db.status().state).toBe('connecting')
    first.resolve()
    const stop = await running
    expect(db.status().state).toBe('offline')
    house.delay = second.promise
    await clock.to('2026-12-14T08:00:30')
    expect([house.opens, db.status().state]).toEqual([2, 'offline'])
    house.online = true
    second.resolve()
    await settle()
    expect(db.status().state).toBe('collecting')
    stop()
  })

  it('is connecting after a resume, also when the last try before the pause failed', async () => {
    const { house, db, run } = await office()
    house.online = false
    await run()
    db.pause()
    expect(db.status().state).toBe('paused')
    db.resume()
    expect(db.status().state).toBe('connecting')
    await settle()
    expect(db.status().state).toBe('offline')
  })

  it('stays connecting when a try fails during a pause', async () => {
    const { house, db, run } = await office()
    const answer = Promise.withResolvers<void>()
    house.online = false
    house.delay = answer.promise
    const running = run()
    await settle()
    db.pause()
    answer.resolve()
    await running
    db.resume()
    expect(db.status().state).toBe('connecting')
    expect(console.warn).not.toHaveBeenCalled()
  })

  it('tries a rejected token again after one hour, or at once after an owner action', async () => {
    const { clock, house, db } = await office()
    let isValid = false
    let tries = 0
    const opening = async () => {
      tries++
      if (!isValid) throw new WrongToken('Home Assistant rejected the access token')
      return house.open()
    }
    const stop = await start(opening, db, clock)
    await clock.to('2026-12-14T08:59:59')
    expect([tries, db.status().state]).toEqual([1, 'offline'])
    await clock.to('2026-12-14T09:00')
    expect(tries).toBe(2)
    await clock.to('2026-12-14T09:10')
    db.pause()
    db.resume()
    await settle()
    expect(tries).toBe(3)
    await clock.to('2026-12-14T10:09:59')
    expect(tries).toBe(3)
    db.saveSelection([desk, bell], ['presence:office', 'doorbell'])
    await settle()
    expect(tries).toBe(4)
    expect(vi.mocked(console.warn).mock.calls).toEqual([
      ['Collection stopped: Home Assistant rejected the access token'],
    ])
    isValid = true
    await clock.to('2026-12-14T11:10')
    expect([tries, db.status().state]).toEqual([5, 'collecting'])
    // Another failure does not wait for so long.
    house.drop()
    await clock.to('2026-12-14T11:11')
    house.online = true
    await clock.to('2026-12-14T11:12')
    expect(db.status().state).toBe('collecting')
    stop()
  })

  it('does not connect before a selection exists, and starts at once on a save', async () => {
    const { clock, house, db, run } = await collecting('2026-12-14T08:00', [desk], [])
    await run()
    await clock.to('2026-12-14T09:00')
    expect([house.opens, db.status().state]).toEqual([0, 'idle'])
    db.saveSelection([desk], ['presence:office'])
    expect(db.status().state).toBe('connecting')
    await settle()
    expect([house.opens, db.status().state]).toEqual([1, 'collecting'])
  })

  it('dates by the new time zone of the home, soon after the wizard stored it', async () => {
    const { clock, house, db, run } = await office()
    house.past(desk, { '2026-12-14T07:00': 'on' })
    await run()
    await clock.to('2026-12-14T09:00')
    house.zone = 'Asia/Tokyo'
    db.setZone(house.zone)
    // In Tokyo, it is 01:00 of the next day.
    await clock.to('2026-12-14T17:00')
    expect(factsOn(db, tomorrow)['presence:office']?.validSeconds).toBe(hours(1))
    expect(factsOn(db, today)['presence:office']?.validSeconds).toBe(hours(8) - 30)
    expect([house.opens, db.zone(), db.status().state]).toEqual([2, 'Asia/Tokyo', 'collecting'])
    expect(console.warn).not.toHaveBeenCalled()
  })

  it('stops for good: no timer, no watcher, no later write', async () => {
    const { clock, house, db, run } = await office()
    house.past(desk, { '2026-12-14T07:00': 'on' })
    const stop = await run()
    await clock.to('2026-12-14T09:00')
    stop()
    db.saveSelection([desk, bell], ['presence:office', 'doorbell'])
    await clock.to('2026-12-14T12:00')
    expect(clock.timers.size + house.watchers.size).toBe(0)
    expect(house.connection.alive).toBe(false)
    expect(factsOn(db, today)['presence:office']?.validSeconds).toBe(hours(1))
  })

  it('closes a connection that opens after stop', async () => {
    const { clock, house, db } = await office()
    house.online = false
    const slow = Promise.withResolvers<void>()
    const opening = async () => {
      if (house.online) await slow.promise
      return house.open()
    }
    const stop = await start(opening, db, clock)
    house.online = true
    await clock.to('2026-12-14T08:01')
    stop()
    slow.resolve()
    await settle()
    expect([house.opens, house.connection.alive, db.status().state]).toEqual([
      2,
      false,
      'connecting',
    ])
  })

  it('stops at once during a slow first connection, and leaves the store alone', async () => {
    const { clock, house, db } = await collecting('2026-12-14T08:00', [desk], ['presence:office'])
    const warn = vi.spyOn(console, 'warn')
    onTestFinished(() => warn.mockRestore())
    const { promise, resolve } = Promise.withResolvers<void>()
    house.delay = promise
    const stopping = new AbortController()
    const started = start(house.open, db, clock, stopping.signal)
    await settle()
    expect(house.opens).toBe(1)
    stopping.abort()
    expect(clock.timers.size).toBe(0)
    db.close()
    resolve()
    await started
    expect(house.connections.map((c) => c.alive)).toEqual([false])
    expect(warn).not.toHaveBeenCalled()
  })

  it('works with the real adapter', async () => {
    const clock = new FakeClock('2026-12-14T09:00')
    const home = new FakeHome()
    const store = openStore(':memory:', clock.now)
    const front = sensor('event.front', 'doorbell', { registryId: null })
    store.saveSelection([front], ['doorbell'])
    home.states = [state(front.id, iso('07:00:00'), '07:00:00')]
    const stop = await start(() => open(home), store, clock)
    await settle()
    await clock.to(Date.parse(iso('08:30:00')))
    home.change(state(front.id, iso('08:30:00'), '08:30:00'))
    await clock.to(Date.parse(iso('09:00:00')))
    expect(factsOn(store, today).doorbell).toMatchObject({ numerator: 1, validSeconds: hours(1) })
    expect(store.status()).toMatchObject({ state: 'collecting', review: [] })
    stop()
    expect(home.phase).toBe('closed')
  })
})
