import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { settle } from './fake-home.ts'
import { bell, collecting, desk, dryer, factsOn, meter, sensor, zone } from './fake-source.ts'

const today = '2026-12-14'
const tomorrow = '2026-12-15'
const hours = (n: number) => n * 3600

const office = () => collecting('2026-12-14T08:00', [desk], ['presence:office'])

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe('mapping changes', () => {
  const other = sensor('binary_sensor.other', 'presence:office')

  it('starts a replaced source at midnight, and leaves the rest of the day incomplete', async () => {
    const { clock, house, db, run } = await collecting(
      '2026-12-14T08:00',
      [desk, bell],
      ['presence:office', 'doorbell'],
    )
    house.inventory.push(other)
    house.past(desk, { '2026-12-14T07:00': 'on' })
    house.past(other, { '2026-12-13T07:00': 'on' })
    house.past(bell, { '2026-12-14T07:00': 'press' })
    await run()
    await clock.to('2026-12-14T12:00')
    db.saveSelection([other, bell], ['presence:office', 'doorbell'])
    await clock.to('2026-12-14T13:00')
    house.set(desk, 'off')
    await clock.to('2026-12-16T12:00')
    expect(factsOn(db, today)).toEqual({
      'presence:office': expect.objectContaining({ validSeconds: hours(4) }),
      doorbell: expect.objectContaining({ validSeconds: hours(16) }),
    })
    expect(factsOn(db, tomorrow)).toEqual({
      'presence:office@2': expect.objectContaining({ numerator: hours(24), quality: 'observed' }),
      doorbell: expect.objectContaining({ validSeconds: hours(24) }),
    })
    expect(factsOn(db, '2026-12-13')).not.toHaveProperty('presence:office@2')
  })

  it('counts one event once, and ignores the old source, while both watches run', async () => {
    const ids = ['presence:office', 'doorbell']
    const { clock, house, db, run } = await collecting('2026-12-14T08:00', [desk, bell], ids)
    house.inventory.push(other)
    house.past(other, { '2026-12-14T07:00': 'on' })
    house.past(bell, { '2026-12-14T07:00': 'press' })
    await run()
    await clock.to('2026-12-14T09:00')
    const answer = Promise.withResolvers<void>()
    house.delay = answer.promise
    db.saveSelection([other, bell], ids)
    await settle()
    expect(house.watchers.size).toBe(2)
    house.set(desk, 'off')
    house.set(bell, 'press')
    house.set(bell, 'press', clock.time + 1)
    answer.resolve()
    await clock.to('2026-12-16T00:01')
    expect(house.watchers.size).toBe(1)
    expect(factsOn(db, today).doorbell).toMatchObject({ numerator: 2, validSeconds: hours(16) })
    expect(factsOn(db, tomorrow)['presence:office@2']?.numerator).toBe(hours(24))
  })

  it('does not disturb a run or a room when another sensor is added or relabelled', async () => {
    const items = [dryer, desk]
    const ids = ['cycles:dryer', 'presence:office']
    const { clock, house, db, run } = await collecting('2026-12-14T08:00', items, ids)
    house.inventory.push(bell)
    house.past(dryer, { '2026-12-14T07:00': 'idle' })
    house.past(desk, { '2026-12-14T07:00': 'on' })
    house.past(bell, { '2026-12-14T07:00': 'press' })
    await run()
    await clock.to('2026-12-14T09:00')
    house.set(dryer, 'running')
    await clock.to('2026-12-14T09:30:10')
    db.saveSelection([dryer, { ...desk, label: 'Desk' }, bell], [...ids, 'doorbell'])
    await settle()
    await clock.to('2026-12-14T10:00')
    house.set(dryer, 'idle')
    house.set(bell, 'press')
    await clock.to('2026-12-14T12:00')
    expect(factsOn(db, today)).toMatchObject({
      'cycles:dryer': { numerator: 1, validSeconds: hours(4) },
      'presence:office': { numerator: hours(4), validSeconds: hours(4) },
      doorbell: { numerator: 1, validSeconds: hours(2.5) - 10 },
    })
    expect(house.watchers.size).toBe(1)
  })

  it('follows a renamed entity at the next connection', async () => {
    const { clock, house, db, run } = await office()
    const renamed = { ...desk, id: 'binary_sensor.renamed' }
    house.inventory = [renamed]
    house.past(renamed, { '2026-12-14T07:00': 'on' })
    await run()
    await clock.to('2026-12-14T09:00')
    expect(db.selection()).toMatchObject({
      items: [{ id: renamed.id, label: desk.label }],
      versions: { ':office': { version: 1 } },
      review: [],
    })
    expect(factsOn(db, today)['presence:office']?.numerator).toBe(hours(1))
  })

  it('finds an entity that was late at startup, or renamed while connected', async () => {
    const { clock, house, db, run } = await office()
    house.past(desk, { '2026-12-14T07:00': 'on' })
    house.inventory = []
    await run()
    expect(db.status().review).toEqual([desk.id])
    house.inventory = [desk]
    await clock.to('2026-12-14T09:00')
    expect(db.status().review).toEqual([])
    const renamed = { ...desk, id: 'binary_sensor.renamed' }
    house.past(renamed, { '2026-12-14T09:00': 'on' })
    house.inventory = [renamed]
    house.set(desk, null)
    await clock.to('2026-12-14T10:00')
    const measured = factsOn(db, today)['presence:office']?.validSeconds
    expect(measured).toBeGreaterThanOrEqual(hours(2) - 2 * 300)
    expect(db.selection().versions[':office']?.version).toBe(1)
  })

  it('never takes a new entity with the old name for the selected one', async () => {
    const { clock, house, db, run } = await collecting(
      '2026-12-14T08:00',
      [desk, bell],
      ['presence:office', 'doorbell'],
    )
    house.past(desk, { '2026-12-10T07:00': 'on' })
    house.past(bell, { '2026-12-10T07:00': 'press' })
    house.inventory = [{ ...desk, registryId: 'reg-new' }, bell]
    await run()
    await clock.to('2026-12-16T09:00')
    expect(db.status().review).toEqual([desk.id])
    expect(house.watched.flat()).not.toContain(desk.id)
    expect(house.requests.flatMap((r) => r.ids)).not.toContain(desk.id)
    expect(factsOn(db, tomorrow)).toMatchObject({
      'presence:office': { numerator: null, validSeconds: 0, quality: 'missing' },
      doorbell: { numerator: 0, validSeconds: hours(24) },
    })
    expect(factsOn(db, '2026-12-13')).toHaveProperty('doorbell')
    expect(factsOn(db, '2026-12-13')).not.toHaveProperty('presence:office')
  })

  it('asks for a review of a lost entity that has no supported kind', async () => {
    const { house, db, run } = await collecting(
      '2026-12-14T08:00',
      [{ ...desk, kind: 'other' }],
      ['presence:office'],
    )
    house.inventory = [bell]
    await run()
    expect(db.status().review).toEqual([desk.id])
  })

  it('matches by entity id when the registry is denied', async () => {
    const { house, db, run } = await office()
    house.mode = 'manual'
    house.inventory = [{ ...desk, registryId: null }]
    await run()
    expect(db.status().review).toEqual([])
  })
})

describe('owner actions', () => {
  it('stays paused across a restart, and leaves the pause unmeasured', async () => {
    const { clock, house, db, run } = await office()
    house.past(desk, { '2026-12-14T07:00': 'on' })
    const stop = await run()
    await clock.to('2026-12-14T09:00:10')
    db.pause()
    expect(house.connection.alive).toBe(false)
    await clock.to('2026-12-14T10:00')
    stop()
    await run()
    await clock.to('2026-12-14T11:00')
    expect([house.opens, db.status().state]).toEqual([1, 'paused'])
    db.resume()
    await settle()
    await clock.to('2026-12-14T12:00')
    expect(db.status().state).toBe('collecting')
    expect(factsOn(db, today)['presence:office']?.validSeconds).toBe(hours(2))
  })

  it.each(['check', 'connection'])('does not report a pause during a %s', async (wait) => {
    const { clock, house, db, run } = await office()
    if (wait === 'check') await run()
    const answer = Promise.withResolvers<void>()
    house.delay = answer.promise
    if (wait === 'check') await clock.to('2026-12-14T08:00:30')
    else void run()
    await settle()
    house.online = false
    db.pause()
    answer.resolve()
    await settle()
    expect(db.status().state).toBe('paused')
    expect(console.warn).not.toHaveBeenCalled()
  })

  it('stops only what no story needs after a deletion', async () => {
    const air = sensor('sensor.air', 'co2:office', { unit: 'ppm' })
    const { clock, house, db, run } = await collecting(
      '2026-12-14T08:00',
      [desk, air, bell],
      ['presence:office', 'air:office', 'airGap:office', 'doorbell', 'quiet'],
    )
    house.past(desk, { '2026-12-14T07:00': 'on' })
    house.past(air, { '2026-12-14T07:00': 700 })
    house.past(bell, { '2026-12-14T07:00': 'press' })
    await run()
    await clock.to('2026-12-14T09:00')
    db.deleteStory('presence:office')
    db.deleteStory('doorbell')
    await clock.to('2026-12-14T10:00')
    expect(Object.keys(factsOn(db, today)).sort()).toEqual([
      'air:office',
      'airGap.clear:office',
      'airGap.occupied:office',
      'doorbell',
    ])
    expect(factsOn(db, today)['airGap.occupied:office']?.validSeconds).toBe(hours(2))
    db.deleteStory('airGap:office')
    db.deleteStory('quiet')
    await clock.to('2026-12-14T11:00')
    expect(Object.keys(factsOn(db, today))).toEqual(['air:office'])
    expect(factsOn(db, today)['air:office']?.validSeconds).toBe(hours(3))
    expect(house.watched.at(-1)).toEqual([air.id])
    expect(house.watchers.size).toBe(1)
  })

  it('writes nothing after a reset', async () => {
    const { clock, house, db, run } = await office()
    house.past(desk, { '2026-12-10T07:00': 'on' })
    await run()
    await clock.to('2026-12-14T09:00')
    db.reset()
    house.set(desk, 'off')
    await clock.to('2026-12-15T09:00')
    expect(db.status()).toMatchObject({ state: 'idle', lastCheck: null, earliest: null })
    expect(house.connection.alive).toBe(false)
  })

  it('expires facts after ten years in the daily job, also while paused', async () => {
    const { clock, db, run } = await collecting('2026-12-14T03:00', [meter], ['grid'])
    const old = {
      metric: 'grid',
      mappingVersion: 1,
      numerator: 1,
      denominator: null,
      validSeconds: 86_400,
      expectedSeconds: 86_400,
      quality: 'observed',
    } as const
    db.setZone(zone)
    db.put({ ...old, date: '2016-12-13' }, { ...old, date: '2016-12-14' })
    db.pause()
    await run()
    expect(db.status().earliest).toBe('2016-12-13')
    await clock.to('2026-12-14T03:15')
    expect(db.status().earliest).toBe('2016-12-14')
  })
})
