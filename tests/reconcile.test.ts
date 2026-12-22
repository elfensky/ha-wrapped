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
    expect(house.requests.at(-1)?.from).toBe('2026-11-30T00:00')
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
    expect(days).toEqual(['13', '12', '11', '10', '09', '08', '04', '30'])
    expect(presence(db, '2026-12-10')).toMatchObject({ numerator: hours(2) })
    expect(presence(db, '2026-12-04')).toMatchObject({ numerator: hours(1) })
    expect(db.status().failedDates).toEqual([])
    expect(db.status().lastImport).not.toBeNull()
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
      if (w.start === at('2026-12-12T00:00')) db.deleteStory('presence:office')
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
    expect(house.requests.filter((r) => r.ids.includes(meter.id)).length).toBeLessThan(6)
    await clock.to('2026-12-14T23:00')
    expect(factsOn(db, '2026-12-14')).not.toHaveProperty('grid')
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
