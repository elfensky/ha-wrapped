import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Store } from '../src/store.ts'
import { settle } from './fake-home.ts'
import {
  at,
  bell,
  collecting,
  desk,
  dryer,
  factsOn,
  HOUR,
  type FakeHouse,
  meter,
  sensor,
  washer,
  zone,
} from './fake-source.ts'

const hours = (n: number) => n * 3600
const presence = (db: Store, date: string) => factsOn(db, date)['presence:office']

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
})

/** A desk that is used from 09:00 to 10:00 on each day from 1 December. */
async function office(local: string) {
  const setup = await collecting(local, [desk], ['presence:office'])
  for (let day = 1; day <= 20; day++) {
    const date = `2026-12-${String(day).padStart(2, '0')}`
    if (at(`${date}T10:00`) >= setup.clock.time) break
    setup.house.past(desk, { [`${date}T09:00`]: 'on', [`${date}T10:00`]: 'off' })
  }
  setup.house.retained = at('2026-12-01T09:00')
  return setup
}

describe('history', () => {
  it('imports completed days as estimates until Home Assistant has no more', async () => {
    const { house, db, run } = await office('2026-12-14T12:00')
    await run()
    await settle()
    for (const date of ['2026-12-13', '2026-12-05', '2026-12-02'])
      expect(presence(db, date)).toMatchObject({
        numerator: hours(1),
        validSeconds: hours(24),
        quality: 'estimated',
      })
    expect(presence(db, '2026-12-01')).toMatchObject({ validSeconds: hours(15) })
    expect(presence(db, '2026-12-14')?.validSeconds ?? 0).toBe(0)
    expect(house.requests.map((r) => r.from).slice(0, 2)).toEqual([
      '2026-12-13T00:00',
      '2026-12-12T00:00',
    ])
    // Seven empty days in a row end the walk.
    expect(house.requests.at(-1)?.from).toBe('2026-11-24T00:00')
    expect(db.status()).toMatchObject({
      lastImport: new Date(at('2026-12-14T12:00')).toISOString(),
      earliest: '2026-12-01',
      failedDates: [],
    })
  })

  it('never replaces measured live time, and fills the days without it', async () => {
    const { clock, house, db, run } = await office('2026-12-12T18:00')
    const stop = await run()
    await clock.to('2026-12-12T19:00')
    stop()
    await clock.to('2026-12-14T12:00')
    house.past(desk, { '2026-12-13T09:00': 'on', '2026-12-13T11:00': 'off' })
    await run()
    await clock.to('2026-12-14T13:00')
    expect(presence(db, '2026-12-12')).toMatchObject({
      numerator: 0,
      validSeconds: hours(1),
      quality: 'observed',
    })
    expect(presence(db, '2026-12-13')).toMatchObject({ numerator: hours(2), quality: 'estimated' })
  })

  it('keeps the longer history when Home Assistant forgets', async () => {
    const { clock, house, db, run } = await office('2026-12-14T12:00')
    const past = { start: 0, end: at('2026-12-14T00:00'), zone, period: 'day' } as const
    await run()
    await settle()
    const before = db.read(past)
    house.retained = at('2026-12-13T12:00')
    await clock.to('2026-12-15T04:00')
    expect(before).toHaveLength(13)
    expect(db.read(past)).toEqual(before)
  })

  it('takes late records of the last seven days, and older dates without a fact', async () => {
    const { clock, house, db, run } = await office('2026-12-14T12:00')
    house.failing = (w) => w.start === at('2026-12-04T00:00')
    await run()
    await settle()
    expect(db.status()).toMatchObject({ failedDates: ['2026-12-04'], lastImport: null })
    expect(presence(db, '2026-12-04')).toBeUndefined()
    expect(presence(db, '2026-12-03')).toMatchObject({ numerator: hours(1) })
    expect(console.warn).toHaveBeenCalledTimes(1)
    house.failing = () => false
    house.requests = []
    house.log.find((c) => c.at === at('2026-12-10T10:00'))!.at += HOUR
    await clock.to('2026-12-15T03:14')
    expect(house.requests).toEqual([])
    await clock.to('2026-12-15T03:16')
    // 14 December has live evidence. The dates between have facts.
    const days = house.requests.map((r) => r.from.slice(8, 10))
    const empty = ['30', '29', '28', '27', '26', '25', '24']
    expect(days).toEqual(['13', '12', '11', '10', '09', '08', '04', ...empty])
    expect(presence(db, '2026-12-10')).toMatchObject({ numerator: hours(2) })
    expect(presence(db, '2026-12-04')).toMatchObject({ numerator: hours(1) })
    expect(db.status().failedDates).toEqual([])
    expect(db.status().lastImport).not.toBeNull()
  })

  it.each([
    [6, true],
    [7, false],
  ])('after %i days without any evidence, reads older days: %s', async (length, older) => {
    const { house, db, run } = await collecting('2026-12-14T12:00', [desk], ['presence:office'])
    const back = Temporal.PlainDate.from('2026-12-03').add({ days: length }).toString()
    house.past(desk, {
      '2026-12-01T00:00': 'on',
      '2026-12-03T00:00': null,
      [`${back}T00:00`]: 'on',
    })
    await run()
    await settle()
    expect(presence(db, back)).toMatchObject({ numerator: hours(24) })
    expect(presence(db, '2026-12-02') !== undefined).toBe(older)
  })

  it('does not add up gaps on both sides of a day with evidence', async () => {
    const { clock, house, db, run } = await collecting(
      '2026-12-20T12:00',
      [desk],
      ['presence:office'],
    )
    house.past(desk, {
      '2026-12-01T00:00': 'on',
      '2026-12-04T00:00': null,
      '2026-12-08T00:00': 'on',
      '2026-12-09T00:00': null,
      '2026-12-13T00:00': 'on',
    })
    house.failing = (w) => w.start === at('2026-12-03T00:00')
    await run()
    await settle()
    expect(presence(db, '2026-12-02')).toMatchObject({ numerator: hours(24) })
    expect(presence(db, '2026-12-03')).toBeUndefined()
    // The day between the gaps now has a fact, so the next walk skips it.
    house.failing = () => false
    await clock.to('2026-12-21T04:00')
    expect(presence(db, '2026-12-03')).toMatchObject({ numerator: hours(24) })
  })

  it('never fills a date with a pause, also after a restart', async () => {
    const items = [desk, meter]
    const ids = ['presence:office', 'grid']
    const { clock, house, db, run } = await collecting('2026-12-10T12:00', items, ids)
    house.past(desk, { '2026-12-01T00:00': 'on' })
    house.use(meter, '2026-12-01T00:00', '2026-12-20T00:00', 1)
    const stop = await run()
    await clock.to('2026-12-10T13:00')
    db.pause()
    await clock.to('2026-12-12T09:00')
    stop()
    db.resume()
    // A second pause, shorter than a minute.
    await clock.to('2026-12-14T09:00')
    db.pause()
    db.resume()
    await clock.to('2026-12-16T12:00')
    await run()
    await clock.to('2026-12-17T04:00')
    const measured = (date: string) => {
      const { grid, 'presence:office': office } = factsOn(db, date)
      return [grid?.numerator ?? null, office?.validSeconds ?? null]
    }
    expect(measured('2026-12-09')).toEqual([24, hours(24)])
    expect(measured('2026-12-10')).toEqual([null, hours(1)])
    expect(measured('2026-12-11')).toEqual([null, null])
    expect(measured('2026-12-12')).toEqual([null, null])
    expect(measured('2026-12-13')).toEqual([24, hours(24)])
    expect(measured('2026-12-14')).toEqual([null, null])
    expect(measured('2026-12-15')).toEqual([24, hours(24)])
  })

  it('stops asking when Home Assistant refuses every day', async () => {
    const { house, db, run } = await office('2026-12-14T12:00')
    house.failing = () => true
    await run()
    await settle()
    expect(house.requests).toHaveLength(7)
    expect(db.status()).toMatchObject({ state: 'collecting', lastImport: null })
    expect(db.status().failedDates).toHaveLength(7)
  })

  it('repeats an import that a lost connection cut off', async () => {
    const { clock, house, db, run } = await office('2026-12-14T12:00')
    house.failing = (w) => {
      const cut = w.start === at('2026-12-10T00:00')
      if (cut) house.end()
      return cut
    }
    await run()
    await settle()
    expect(presence(db, '2026-12-11')).toBeDefined()
    expect(presence(db, '2026-12-09')).toBeUndefined()
    expect(db.status().failedDates).toEqual([])
    house.failing = () => false
    await clock.to('2026-12-14T12:01')
    expect(presence(db, '2026-12-02')).toMatchObject({ numerator: hours(1) })
  })

  it('runs the daily job once per local day, also when the clock goes back', async () => {
    const { clock, house, run } = await collecting('2026-10-24T04:00', [desk], ['presence:office'])
    house.past(desk, { '2026-10-23T09:00': 'on' })
    await run()
    await settle()
    const imported = async (until: string) => {
      house.requests = []
      await clock.to(until)
      return house.requests.length > 0
    }
    expect(await imported('2026-10-24T23:59')).toBe(false)
    expect(await imported('2026-10-25T03:14')).toBe(false)
    expect(await imported('2026-10-25T03:16')).toBe(true)
    expect(await imported('2026-10-25T23:59')).toBe(false)
  })

  it('counts a run that crossed midnight on the day it ended', async () => {
    const { house, db, run } = await collecting(
      '2026-12-14T12:00',
      [washer, dryer],
      ['cycles:washer', 'cycles:dryer'],
    )
    house.past(dryer, {
      '2026-12-12T08:00': 'idle',
      '2026-12-12T23:00': 'running',
      '2026-12-13T00:30': 'idle',
    })
    house.past(washer, {
      '2026-12-12T08:00': 1,
      '2026-12-12T23:00': 900,
      '2026-12-12T23:57': 1,
    })
    await run()
    await settle()
    expect(factsOn(db, '2026-12-12')).toMatchObject({
      'cycles:dryer': { numerator: 0 },
      'cycles:washer': { numerator: 0 },
    })
    expect(factsOn(db, '2026-12-13')).toMatchObject({
      'cycles:dryer': { numerator: 1, quality: 'estimated' },
      'cycles:washer': { numerator: 1, quality: 'estimated' },
    })
  })

  it('imports a role that is new to its scope, without a second version', async () => {
    const { clock, house, db, run } = await office('2026-12-14T12:00')
    const air = sensor('sensor.air', 'co2:office', { unit: 'ppm' })
    house.inventory.push(air)
    house.past(air, { '2026-12-08T00:00': 800 })
    await run()
    await settle()
    db.saveSelection([desk, air], ['presence:office', 'air:office'])
    await settle()
    await clock.to('2026-12-14T13:00')
    expect(factsOn(db, '2026-12-10')['air:office']).toMatchObject({ validSeconds: hours(24) })
    expect(factsOn(db, '2026-12-14')['air:office']).toMatchObject({ validSeconds: hours(1) })
  })

  it('does not write an import into a selection that changed meanwhile', async () => {
    const { clock, house, db, run } = await collecting(
      '2026-12-14T12:00',
      [desk, bell],
      ['presence:office', 'doorbell'],
    )
    house.past(desk, { '2026-12-10T09:00': 'on' })
    house.past(bell, { '2026-12-10T09:00': 'press' })
    house.failing = (w) => {
      if (w.start === at('2026-12-12T00:00')) db.deleteStories(['presence:office'])
      return false
    }
    await run()
    await settle()
    expect(factsOn(db, '2026-12-12')).toEqual({})
    house.failing = () => false
    await clock.to('2026-12-14T12:01')
    expect(Object.keys(factsOn(db, '2026-12-12'))).toEqual(['doorbell'])
  })
})

describe('grid', () => {
  it('reads energy from hourly statistics only, up to midnight', async () => {
    const { clock, house, db, run } = await collecting(
      '2026-12-14T12:00',
      [meter, bell],
      ['grid', 'gridNight', 'doorbell'],
    )
    house.past(bell, { '2026-12-14T07:00': 'press' })
    house.use(meter, '2026-08-01T00:00', '2026-12-14T12:00', 0.5)
    await run()
    await settle()
    for (const date of ['2026-12-13', '2026-12-01', '2026-08-02'])
      expect(factsOn(db, date)).toMatchObject({
        grid: { numerator: 12, validSeconds: hours(24), quality: 'observed' },
        gridNight: { numerator: 2.5, denominator: 12, validSeconds: hours(5) },
      })
    expect(factsOn(db, '2026-10-25').grid).toMatchObject({ numerator: 12.5 })
    expect(db.status().earliest).toBe('2026-08-01')
    expect(house.watched.flat()).not.toContain(meter.id)
    await clock.to('2026-12-14T23:00')
    expect(factsOn(db, '2026-12-14')).not.toHaveProperty('grid')
  })

  it('reads years behind a gap of days that an earlier import left', async () => {
    const { clock, house, db, run } = await collecting('2026-12-14T12:00', [meter], ['grid'])
    house.use(meter, '2025-01-01T00:00', '2026-11-01T00:00', 1)
    house.use(meter, '2026-11-15T00:00', '2026-12-16T00:00', 1)
    house.failing = (w) => w.start < at('2026-09-01T00:00')
    await run()
    await settle()
    expect(db.status().earliest).toBe('2026-09-08')
    house.failing = () => false
    await clock.to('2026-12-15T04:00')
    expect(db.status().earliest).toBe('2025-01-01')
  })

  it.each([
    ['in the last week', '2026-12-04T00:00', '2026-12-14T00:00'],
    ['longer than one request', '2026-01-10T00:00', '2026-08-20T00:00'],
  ])('reads years behind a gap %s, within a fixed number of requests', async (_, from, to) => {
    const { house, db, run } = await collecting('2026-12-14T12:00', [meter], ['grid'])
    house.use(meter, '2025-01-01T00:00', from, 1)
    if (to < '2026-12-14') house.use(meter, to, '2026-12-14T00:00', 1)
    await run()
    await settle()
    expect(db.status()).toMatchObject({ earliest: '2025-01-01', failedDates: [] })
    // One for the last week, and one per 90 days of ten years.
    expect(house.requests).toHaveLength(42)
  })

  it('rebuilds from the right meter after the wrong one was deleted', async () => {
    const solar = sensor('sensor.solar', 'grid', { unit: 'kWh' })
    const ids = ['grid', 'gridNight']
    const { clock, house, db, run } = await collecting('2026-12-12T12:00', [solar], ids)
    house.inventory.push(meter)
    house.use(solar, '2024-01-01T00:00', '2026-12-15T00:00', 9)
    house.use(meter, '2024-06-01T00:00', '2026-12-15T00:00', 0.5)
    await run()
    await clock.to('2026-12-14T12:00')
    expect(factsOn(db, '2024-02-01').grid?.numerator).toBe(216)
    db.deleteStories(ids)
    db.saveSelection([meter], ids)
    await clock.to('2026-12-14T12:01')
    expect(db.status().earliest).toBe('2024-06-01')
    for (const date of ['2024-06-02', '2025-07-01', '2026-12-13'])
      expect(factsOn(db, date).grid).toMatchObject({ numerator: 12, mappingVersion: 1 })
  })

  describe('after a change in Home Assistant while connected', () => {
    const main = { ...meter, id: 'sensor.main' }
    const other = { ...meter, registryId: 'reg-other' }
    const asked = (house: FakeHouse) => new Set(house.requests.flatMap((r) => r.ids))

    async function connected() {
      const setup = await collecting('2026-12-14T12:00', [meter, desk], ['grid', 'presence:office'])
      setup.house.use(meter, '2026-12-10T00:00', '2026-12-14T12:00', 1)
      setup.house.past(desk, { '2026-12-10T00:00': 'on' })
      await setup.run()
      await setup.clock.to('2026-12-14T20:00')
      setup.house.requests = []
      return setup
    }

    it('follows a renamed meter, and never reads another one under the old id', async () => {
      const { clock, house, db } = await connected()
      house.inventory = [main, other, desk]
      house.use(main, '2026-12-10T00:00', '2026-12-16T00:00', 2)
      house.use(meter, '2026-12-14T12:00', '2026-12-16T00:00', 9)
      await clock.to('2026-12-15T04:00')
      expect(factsOn(db, '2026-12-14').grid?.numerator).toBe(48)
      expect(asked(house)).toContain(main.id)
      expect(asked(house)).not.toContain(meter.id)
      expect(db.selection().items[0]?.id).toBe(main.id)
    })

    it('reads no meter when only the old id is left', async () => {
      const { clock, house, db } = await connected()
      house.inventory = [other, desk]
      house.use(meter, '2026-12-14T12:00', '2026-12-16T00:00', 9)
      await clock.to('2026-12-15T04:00')
      expect(asked(house)).not.toContain(meter.id)
      expect(factsOn(db, '2026-12-13').grid?.numerator).toBe(24)
      expect(db.status().review).toEqual([meter.id])
    })

    it('takes a change of another device into the live evidence too', async () => {
      const { clock, house, db } = await connected()
      const renamed = { ...desk, id: 'binary_sensor.renamed' }
      house.inventory = [meter, renamed]
      house.past(renamed, { '2026-12-14T21:00': 'on' })
      await clock.to('2026-12-15T04:00')
      expect(house.watched.at(-1)).toEqual([renamed.id])
      expect(presence(db, '2026-12-14')?.validSeconds).toBe(hours(12))
    })

    it('imports nothing without an inventory, reports it once, and tries again', async () => {
      const { clock, house, db } = await connected()
      house.inventory = [main, other, desk]
      house.use(main, '2026-12-10T00:00', '2026-12-16T00:00', 2)
      house.look = async () => {
        throw new Error('Home Assistant refused get_states')
      }
      await clock.to('2026-12-15T05:00')
      expect(house.requests).toEqual([])
      expect(console.warn).toHaveBeenCalledTimes(1)
      house.look = async () => {}
      await clock.to('2026-12-15T05:01')
      expect(factsOn(db, '2026-12-14').grid?.numerator).toBe(48)
    })

    it('starts again when a device changes during the import', async () => {
      const { clock, house, db } = await connected()
      house.use(main, '2026-12-10T00:00', '2026-12-16T00:00', 2)
      house.failing = () => {
        house.failing = () => false
        db.matchInventory({ mode: 'registry', items: [main, other, desk] })
        house.inventory = [main, other, desk]
        return false
      }
      await clock.to('2026-12-15T04:00')
      expect(factsOn(db, '2026-12-14').grid?.numerator).toBe(48)
    })

    it('leaves the import to the next check when the owner acts during the inventory', async () => {
      const { clock, house, db } = await connected()
      const reply = Promise.withResolvers<void>()
      house.look = () => reply.promise
      await clock.to('2026-12-15T03:15')
      db.pause()
      reply.resolve()
      await settle()
      expect(house.requests).toEqual([])
      expect(console.warn).not.toHaveBeenCalled()
      house.look = async () => {}
      db.resume()
      await clock.to('2026-12-15T03:17')
      expect(house.requests.length).toBeGreaterThan(0)
    })
  })

  it('completes yesterday when its last hour arrives', async () => {
    const { clock, house, db, run } = await collecting('2026-12-15T00:01', [meter], ['grid'])
    house.use(meter, '2026-12-10T00:00', '2026-12-14T23:00', 1)
    await run()
    await settle()
    expect(factsOn(db, '2026-12-14').grid).toMatchObject({ numerator: 23, validSeconds: hours(23) })
    house.use(meter, '2026-12-14T23:00', '2026-12-15T03:00', 1)
    await clock.to('2026-12-15T03:16')
    expect(factsOn(db, '2026-12-14').grid).toMatchObject({ numerator: 24, validSeconds: hours(24) })
  })

  it('keeps the facts of a failed request, and reads the others', async () => {
    const { house, db, run } = await collecting('2026-12-14T12:00', [meter], ['grid'])
    house.use(meter, '2026-08-01T00:00', '2026-12-14T12:00', 0.5)
    house.failing = (w) => w.end === at('2026-12-14T00:00')
    await run()
    await settle()
    expect(db.status().failedDates).toHaveLength(7)
    expect(factsOn(db, '2026-12-13')).toEqual({})
    expect(factsOn(db, '2026-12-01').grid).toMatchObject({ numerator: 12 })
  })
})
