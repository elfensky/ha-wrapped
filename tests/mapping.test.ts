import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { start } from '../src/collector.ts'
import type { Item } from '../src/ha.ts'
import { openStore, type Store } from '../src/store.ts'
import { FakeHome, iso, open, settle, state } from './fake-home.ts'
import {
  bell,
  collecting,
  desk,
  dryer,
  factsOn,
  FakeClock,
  meter,
  sensor,
  zone,
} from './fake-source.ts'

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

  it('ignores the old source while its watch waits for the new snapshot', async () => {
    const ids = ['presence:office', 'doorbell']
    const { clock, house, db, run } = await collecting('2026-12-14T08:00', [desk, bell], ids)
    house.inventory.push(other)
    house.past(other, { '2026-12-14T07:00': 'on' })
    house.past(bell, { '2026-12-14T07:00': 'press' })
    await run()
    await clock.to('2026-12-14T09:00')
    const snapshot = Promise.withResolvers<void>()
    house.slow = () => snapshot.promise
    db.saveSelection([other, bell], ids)
    await settle()
    house.set(desk, 'off')
    house.set(bell, 'press')
    house.set(bell, 'press', clock.time + 1)
    snapshot.resolve()
    await clock.to('2026-12-16T00:01')
    expect(house.watchers.size).toBe(1)
    expect(factsOn(db, today).doorbell).toMatchObject({ numerator: 2, validSeconds: hours(16) })
    expect(factsOn(db, tomorrow)['presence:office@2']?.numerator).toBe(hours(24))
  })

  it('resumes a story that was deselected for a minute', async () => {
    const ids = ['presence:office', 'doorbell']
    const { clock, house, db, run } = await collecting('2026-12-14T08:00', [desk, bell], ids)
    house.past(bell, { '2026-12-14T07:00': 'press' })
    await run()
    await clock.to('2026-12-14T09:00')
    db.saveSelection([desk, bell], ['presence:office'])
    await clock.to('2026-12-14T09:01')
    db.saveSelection([desk, bell], ids)
    await settle()
    await clock.to('2026-12-14T10:00')
    expect(factsOn(db, today).doorbell?.validSeconds).toBe(hours(2) - 60)
  })

  it('observes the next day after a change to another sensor and back', async () => {
    const { clock, house, db, run } = await office()
    house.inventory.push(other)
    house.past(desk, { '2026-12-14T07:00': 'on' })
    await run()
    for (const [time, item] of [
      ['2026-12-14T09:00', other],
      ['2026-12-14T09:01', desk],
    ] as const) {
      await clock.to(time)
      db.saveSelection([item], ['presence:office'])
      await settle()
    }
    await clock.to('2026-12-16T04:00')
    expect(factsOn(db, tomorrow)).toMatchObject({
      'presence:office@2': { numerator: hours(24), quality: 'observed' },
    })
  })

  it('keeps the old watch until a snapshot that comes after the pong', async () => {
    const { clock, house, db, run } = await collecting('2026-12-14T08:00', [bell], ['doorbell'])
    house.past(bell, { '2026-12-14T07:00': 'press' })
    await run()
    await clock.to('2026-12-14T09:00')
    const snapshot = Promise.withResolvers<void>()
    // The snapshot of the other sensor arrives at once.
    house.slow = async (id) => (id === bell.id ? snapshot.promise : undefined)
    db.saveSelection([bell, desk], ['doorbell', 'presence:office'])
    db.saveSelection([bell, dryer], ['doorbell', 'cycles:dryer'])
    await settle()
    await clock.to('2026-12-14T09:00:40')
    house.set(bell, 'press')
    snapshot.resolve()
    await settle()
    expect(house.watchers.size).toBe(1)
    await clock.to('2026-12-14T10:00')
    expect(factsOn(db, today).doorbell).toMatchObject({ numerator: 1, validSeconds: hours(2) })
    db.saveSelection([meter], ['grid'])
    expect(house.watchers.size).toBe(0)
  })

  it('loses no press between the pong and the snapshot of the real adapter', async () => {
    const clock = new FakeClock('2026-12-14T09:00')
    const home = new FakeHome()
    const db = openStore(':memory:', clock.now)
    const front = sensor('event.front', 'doorbell', { registryId: null })
    const hall = sensor('binary_sensor.hall', 'motion:hall', { registryId: null })
    db.saveSelection([front], ['doorbell'])
    home.states = [state(front.id, iso('07:00:00'), '07:00:00'), state(hall.id, 'off')]
    const stop = await start(() => open(home), db, clock)
    await settle()
    await clock.to(Date.parse(iso('08:30:00')))
    home.silent.add('get_states')
    db.saveSelection([front, hall], ['doorbell', 'motionNights:hall'])
    await settle()
    // The import after the save also asks for the states, later.
    const watched = home.sent.findLastIndex((m) => m.type === 'subscribe_events')
    const { id } = home.sent.slice(watched).find((m) => m.type === 'get_states')!
    expect(home.sent.filter((m) => m.type === 'ping').length).toBeGreaterThan(1)
    const press = state(front.id, iso('08:30:00'), '08:30:00')
    home.change(press)
    // The snapshot contains this press. The next one is newer, so both watches deliver it.
    home.change(state(front.id, iso('08:30:01'), '08:30:01'))
    home.push({ id, type: 'result', success: true, result: [press, state(hall.id, 'off')] })
    home.silent.clear()
    await settle()
    await clock.to(Date.parse(iso('09:00:00')))
    expect(factsOn(db, today).doorbell).toMatchObject({ numerator: 2, validSeconds: hours(1) })
    expect(home.sent.filter((m) => m.type === 'unsubscribe_events')).toHaveLength(1)
    stop()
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
      versions: { 'presence:office': { version: 1 } },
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
    expect(db.selection().versions['presence:office']?.version).toBe(1)
  })

  it('follows a rename that the inventory of the wizard applied first', async () => {
    const { clock, house, db, run } = await office()
    house.past(desk, { '2026-12-14T07:00': 'on' })
    await run()
    await clock.to('2026-12-14T09:00')
    const renamed = { ...desk, id: 'binary_sensor.renamed' }
    house.past(renamed, { '2026-12-14T09:00': 'on' })
    house.inventory = [renamed]
    db.matchInventory({ mode: 'registry', items: [renamed] })
    house.set(desk, null)
    await clock.to('2026-12-14T10:00')
    const measured = factsOn(db, today)['presence:office']?.validSeconds
    expect(measured).toBeGreaterThanOrEqual(hours(2) - 300)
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

describe('a removed entity', () => {
  const stranger = { ...desk, registryId: 'reg-stranger' }
  const measured = (db: Store) => factsOn(db, today)['presence:office']?.validSeconds
  const refuse = async () => {
    throw new Error('Home Assistant refused get_states')
  }

  /** One hour of evidence, until Home Assistant deletes the desk. */
  async function hour(...more: Item[]) {
    const ids = ['presence:office', ...more.map((i) => `cycles:${i.role!.split(':')[1]}`)]
    const setup = await collecting('2026-12-14T08:00', [desk, ...more], ids)
    setup.house.past(desk, { '2026-12-14T07:00': 'on' })
    for (const item of more) setup.house.past(item, { '2026-12-14T07:00': 'idle' })
    await setup.run()
    await setup.clock.to('2026-12-14T09:00')
    return setup
  }

  it('gives nothing to a new entity that takes its id at once', async () => {
    const { clock, house, db } = await hour()
    house.inventory = [stranger]
    house.remove(desk)
    house.set(desk, 'on')
    await settle()
    house.set(desk, 'off')
    await clock.to('2026-12-14T10:00')
    expect(measured(db)).toBe(hours(1))
    expect(db.status().review).toEqual([desk.id])
  })

  it('keeps the proven time up to its removal', async () => {
    const { clock, house, db } = await hour()
    house.inventory = [stranger]
    clock.time += 20_000
    house.remove(desk)
    await clock.to('2026-12-14T10:00')
    expect(measured(db)).toBe(hours(1) + 20)
  })

  it('adds no time between its removal and a late message, but only for itself', async () => {
    const { clock, house, db } = await hour(dryer)
    house.inventory = [stranger, dryer]
    clock.time += 20_000
    house.remove(desk, clock.time - 15_000)
    // Without a later check, only the removal itself can store the time of the others.
    house.end()
    expect(measured(db)).toBe(hours(1) + 5)
    expect(factsOn(db, today)['cycles:dryer']?.validSeconds).toBe(hours(1) + 20)
  })

  it.each<[string, number | null, number]>([
    ['before the last check', -60_000, 0],
    ['after the present time', 60_000, 20],
    ['at an unknown time', null, 0],
  ])('proves the right time with a removal %s', async (_, offset, seconds) => {
    const { clock, house, db } = await hour(dryer)
    house.inventory = [stranger, dryer]
    clock.time += 20_000
    for (const { gone } of [...house.watchers])
      gone?.(desk.id, offset === null ? null : clock.time + offset)
    await clock.to('2026-12-14T10:00')
    expect(measured(db)).toBe(hours(1) + seconds)
    expect(factsOn(db, today)['cycles:dryer']?.validSeconds).toBe(hours(2))
  })

  it('stays closed while the inventory fails, also after an owner action', async () => {
    const { clock, house, db } = await hour()
    house.inventory = [stranger]
    house.look = refuse
    house.remove(desk)
    house.set(desk, 'on')
    await clock.to('2026-12-14T09:20')
    db.saveSelection([{ ...desk, label: 'Desk' }], ['presence:office'])
    house.set(desk, 'off')
    await clock.to('2026-12-14T09:40')
    expect(measured(db)).toBe(hours(1))
    house.look = async () => {}
    await clock.to('2026-12-14T10:00')
    expect(measured(db)).toBe(hours(1))
    expect(db.status().review).toEqual([desk.id])
  })

  it('does not trust an inventory that is older than the removal', async () => {
    const { clock, house, db } = await hour()
    const reply = Promise.withResolvers<void>()
    house.look = () => reply.promise
    house.remove(desk)
    house.set(desk, 'on')
    await settle()
    // The first request still finds the desk, and the second one the stranger.
    house.inventory = [stranger]
    house.remove(desk)
    house.set(desk, 'on')
    house.look = async () => {}
    reply.resolve()
    await clock.to('2026-12-14T10:00')
    expect(measured(db)).toBe(hours(1))
    expect(db.status().review).toEqual([desk.id])
  })

  it('continues when it comes back, and disturbs no run of another device', async () => {
    const { clock, house, db } = await hour(dryer)
    house.set(dryer, 'running')
    const reply = Promise.withResolvers<void>()
    house.look = () => reply.promise
    house.remove(desk)
    house.set(desk, 'on')
    reply.resolve()
    await settle()
    await clock.to('2026-12-14T10:00')
    house.set(dryer, 'idle')
    await clock.to('2026-12-14T11:00')
    expect(factsOn(db, today)).toMatchObject({
      'presence:office': { numerator: hours(3), validSeconds: hours(3) },
      'cycles:dryer': { numerator: 1, validSeconds: hours(3) },
    })
    expect([house.opens, house.watchers.size]).toEqual([1, 1])
    expect(db.status().review).toEqual([])
    expect(console.warn).not.toHaveBeenCalled()
  })

  it('continues without a registry id, which nothing can compare', async () => {
    const plain = { ...desk, registryId: null }
    const { clock, house, db, run } = await collecting(
      '2026-12-14T08:00',
      [plain],
      ['presence:office'],
    )
    house.past(plain, { '2026-12-14T07:00': 'on' })
    await run()
    await clock.to('2026-12-14T09:00')
    house.remove(plain)
    house.set(plain, 'on')
    await clock.to('2026-12-14T10:00')
    expect(measured(db)).toBe(hours(2))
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
    db.deleteStories(['presence:office'])
    db.deleteStories(['doorbell'])
    await clock.to('2026-12-14T10:00')
    expect(Object.keys(factsOn(db, today)).sort()).toEqual([
      'air:office',
      'airGap.clear:office',
      'airGap.occupied:office',
      'doorbell',
    ])
    expect(factsOn(db, today)['airGap.occupied:office']?.validSeconds).toBe(hours(2))
    db.deleteStories(['airGap:office'])
    db.deleteStories(['quiet'])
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
