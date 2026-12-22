import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Database } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Fact } from '../src/measure.ts'
import { openStore, planOf, type Store } from '../src/store.ts'
import {
  bell,
  dayOf,
  desk,
  dryer,
  FakeClock,
  factsOn,
  meter,
  sensor,
  washer,
  zone,
} from './fake-source.ts'

const air = sensor('sensor.air', 'co2:office', { unit: 'ppm' })
const w = dayOf('2026-12-14')
const fact = (more: Partial<Fact> = {}): Fact => ({
  metric: 'presence:office',
  date: '2026-12-14',
  mappingVersion: 1,
  numerator: 3600,
  denominator: null,
  validSeconds: 80_000,
  expectedSeconds: 86_400,
  quality: 'estimated',
  ...more,
})
const live = (more: Partial<Fact> = {}) => fact({ quality: 'observed', ...more })

let clock: FakeClock
let db: Store
let folder: string
const versions = () => db.selection().versions

beforeEach(() => {
  clock = new FakeClock('2026-12-14T12:00')
  db = openStore(':memory:', clock.now)
  folder = mkdtempSync(join(tmpdir(), 'ha-wrapped-'))
})
afterEach(() => {
  db.close()
  rmSync(folder, { recursive: true })
})

describe('facts', () => {
  it('returns plain facts of the window only', () => {
    db.put(fact(), fact({ date: '2026-12-13' }), fact({ date: '2026-12-15' }))
    expect(db.read(w)).toStrictEqual([fact()])
    expect(db.read({ ...w, end: w.start })).toEqual([])
  })

  it('keeps versions, metrics and dates apart', () => {
    const all = [fact(), fact({ mappingVersion: 2 }), fact({ metric: 'air:office' })]
    db.put(...all)
    expect(db.read(w)).toHaveLength(3)
    expect(db.read(w)).toEqual(expect.arrayContaining(all))
  })

  it('replaces history only with history that measured at least as much', () => {
    db.put(fact())
    db.put(fact({ numerator: 1, validSeconds: 79_999 }))
    db.put(fact({ numerator: null, validSeconds: 80_000, quality: 'missing' }))
    expect(db.read(w)).toEqual([fact()])
    db.put(fact({ numerator: 5 }))
    expect(db.read(w)).toEqual([fact({ numerator: 5 })])
  })

  it('never replaces measured live time with history', () => {
    db.addLive([live({ validSeconds: 60, expectedSeconds: 60 })], w.start)
    db.put(fact())
    expect(db.read(w)[0]).toMatchObject({ validSeconds: 60, quality: 'observed' })
  })

  it('fills a live day that measured nothing', () => {
    const nothing = { numerator: null, validSeconds: 0, quality: 'missing' } as const
    db.addLive([live(nothing)], w.start)
    db.put(fact())
    expect(db.read(w)).toEqual([fact()])
    db.addLive([live({ ...nothing, expectedSeconds: 30 })], w.start)
    expect(db.read(w)).toEqual([fact()])
  })

  it('sums live parts, with null as absent', () => {
    const part = live({ numerator: 10, denominator: 20, validSeconds: 30, expectedSeconds: 40 })
    const gap = live({
      numerator: null,
      denominator: null,
      validSeconds: 0,
      expectedSeconds: 5,
      quality: 'missing',
    })
    db.addLive([gap], 1)
    db.addLive([part], 2)
    db.addLive([gap], 3)
    db.addLive([{ ...part, quality: 'estimated' }], 4)
    expect(db.read(w)).toEqual([
      live({
        numerator: 20,
        denominator: 40,
        validSeconds: 60,
        expectedSeconds: 90,
        quality: 'estimated',
      }),
    ])
    expect(db.checkpoint()).toBe(4)
  })

  it('merges motion nights by maximum', () => {
    const night = live({ metric: 'motionNights:hall', numerator: 1 })
    db.addLive([night], 1)
    db.addLive([night], 2)
    db.addLive([{ ...night, numerator: 0 }], 3)
    expect(db.read(w)[0]?.numerator).toBe(1)
  })

  it('writes the live facts and the checkpoint together, or neither', () => {
    db.addLive([live()], 1)
    const broken = live({ quality: 'invented' as 'observed', metric: 'air:office' })
    expect(() => db.addLive([live(), broken], 2)).toThrow()
    expect(db.read(w)).toEqual([live()])
    expect(db.checkpoint()).toBe(1)
  })

  it('expires dates before a limit', () => {
    db.put(fact({ date: '2016-12-13' }), fact({ date: '2016-12-14' }))
    db.expire('2016-12-14')
    expect(db.status().earliest).toBe('2016-12-14')
  })
})

describe('selection', () => {
  const ids = ['presence:office', 'air:office', 'grid', 'cycles:washer']
  const items = [desk, air, meter, washer]
  beforeEach(() => {
    db.setZone(zone)
    db.saveSelection(items, ids)
  })

  it('starts each scope at version 1, without a start date', () => {
    const first = { version: 1, start: '' }
    expect(versions()).toEqual({ 'presence:office': first, grid: first, 'cycle:washer': first })
  })

  it('changes nothing on an unchanged save', () => {
    const changed = vi.fn()
    db.onChange(changed)
    const before = db.selection()
    db.saveSelection(items, ids)
    expect(db.selection()).toEqual(before)
    expect(changed).not.toHaveBeenCalled()
  })

  it('keeps the version for a new label and for a renamed entity', () => {
    const renamed = { ...desk, id: 'binary_sensor.new_desk', label: 'New desk' }
    db.saveSelection([renamed, air, meter, washer], ids)
    expect(versions()['presence:office']?.version).toBe(1)
    expect(db.selection().items[0]).toMatchObject({ id: renamed.id, label: 'New desk' })
  })

  it.each([
    ['another source', [{ ...desk, id: 'binary_sensor.b', registryId: 'reg-b' }, air]],
    ['a replacement with the same entity id', [{ ...desk, registryId: 'reg-b' }, air]],
    ['a removed role', [air]],
    ['a deselected role', [{ ...desk, selected: false }, air]],
    [
      'a second sensor for a role',
      [
        desk,
        { ...desk, id: 'binary_sensor.b', registryId: 'reg-b', role: 'presence:office#b' },
        air,
      ],
    ],
  ])('starts a new version of only that scope for %s', (_name, office) => {
    db.saveSelection([...office, meter, washer], ids)
    expect(versions()).toMatchObject({
      'presence:office': { version: 2, start: '2026-12-15' },
      grid: { version: 1 },
      'cycle:washer': { version: 1 },
    })
  })

  describe('with a lost sensor and its replacement under one entity id', () => {
    const next = { ...desk, registryId: 'reg-next', role: 'presence:office#next' }
    const readable = () =>
      planOf(db.selection())
        .readable.filter((i) => i.id === desk.id)
        .map((i) => i.registryId)
    beforeEach(() => {
      db.saveSelection([desk, next, air, meter, washer], ids)
      db.matchInventory({ mode: 'registry', items: [next, air, meter, washer] })
    })

    it('reads the replacement, and asks only about the lost one', () => {
      expect(readable()).toEqual(['reg-next'])
      expect(db.status().review).toEqual([desk.id])
    })

    it('keeps it so after a save and after the deletion of another story', () => {
      db.saveSelection([{ ...desk, label: 'Desk' }, next, air, meter, washer], ids)
      expect(readable()).toEqual(['reg-next'])
      db.deleteStories(['grid'])
      expect(readable()).toEqual(['reg-next'])
      expect(db.status().review).toEqual([desk.id])
    })

    it('asks no more after the lost one is deselected', () => {
      db.saveSelection([next, air, meter, washer], ids)
      expect(readable()).toEqual(['reg-next'])
      expect(db.status().review).toEqual([])
    })
  })

  it('reads a replacement without a registry id under the entity id of a lost sensor', () => {
    const next = { ...desk, registryId: null }
    db.matchInventory({ mode: 'registry', items: [next, air, meter, washer] })
    expect(db.status().review).toEqual([desk.id])
    db.saveSelection([next, air, meter, washer], ids)
    expect(db.status().review).toEqual([])
    db.matchInventory({ mode: 'registry', items: [next, air, meter, washer] })
    expect(db.status().review).toEqual([])
    expect(planOf(db.selection()).readable.map((i) => i.id)).toContain(desk.id)
  })

  it('opens a selection that an earlier version stored with the entity ids of lost items', () => {
    const path = join(folder, 'f.db')
    openStore(path).close()
    const file = new Database(path)
    const review = [desk.id]
    file
      .prepare("INSERT INTO state VALUES ('selection', ?)")
      .run(JSON.stringify({ ...db.selection(), review }))
    file.close()
    const own = openStore(path, clock.now)
    expect(own.status().review).toEqual([desk.id])
    expect(planOf(own.selection()).readable.map((i) => i.id)).not.toContain(desk.id)
    own.matchInventory({ mode: 'registry', items: [desk, air, meter, washer] })
    expect(own.status().review).toEqual([])
    own.close()
  })

  it('keeps a known registry id when the registry is denied', () => {
    db.saveSelection([{ ...desk, registryId: null }, air, meter, washer], ids)
    expect(db.selection().items[0]?.registryId).toBe(desk.registryId)
    expect(versions()['presence:office']?.version).toBe(1)
  })

  it('starts a new version for another profile and for a cycle state instead of a plug', () => {
    const profile = { startWatts: 20, idleWatts: 5 }
    db.saveSelection([desk, air, meter, { ...washer, profile }], ids)
    expect(versions()['cycle:washer']).toEqual({ version: 2, start: '2026-12-15' })
    clock.time += 2 * 86_400_000
    const cycle = { ...dryer, role: 'cycle:washer' }
    db.saveSelection([desk, air, meter, { ...washer, profile }, cycle], ids)
    expect(versions()['cycle:washer']).toEqual({ version: 3, start: '2026-12-17' })
    db.saveSelection([desk, air, meter, cycle], ids)
    expect(versions()['cycle:washer']?.version).toBe(3)
  })

  it('does not count a second change before midnight as another version', () => {
    const other = { ...desk, id: 'binary_sensor.b', registryId: 'reg-b' }
    db.saveSelection([other, air, meter, washer], ids)
    db.saveSelection(items, ids)
    expect(versions()['presence:office']).toEqual({ version: 2, start: '2026-12-15' })
  })

  it('keeps the version when a role is new to its scope or a story is deselected', () => {
    const motion = sensor('binary_sensor.motion', 'motion:office')
    db.saveSelection([...items, motion, bell], [...ids, 'motionNights:office', 'doorbell'])
    db.saveSelection([...items, motion, bell], ['grid'])
    expect(Object.values(versions()).map((v) => v.version)).toEqual([1, 1, 1, 1, 1])
  })

  it('keeps the versions apart of kinds that share a name but no fact', () => {
    const named = (role: string) => sensor(`binary_sensor.${role}`, `${role}:office`)
    const rest = ['motion', 'doorbell', 'flap', 'cycle'].map(named)
    db.saveSelection([...items, ...rest], ids)
    db.saveSelection([air, meter, washer, ...rest], ids)
    expect(versions()).toEqual({
      'presence:office': { version: 2, start: '2026-12-15' },
      ...Object.fromEntries(
        [
          'motion:office',
          'doorbell:office',
          'flap:office',
          'cycle:office',
          'cycle:washer',
          'grid',
        ].map((key) => [key, { version: 1, start: '' }]),
      ),
    })
  })

  it('keeps one version for unscoped roles that share a story', () => {
    const [co2, presence] = [
      { ...air, role: 'co2' },
      { ...desk, role: 'presence' },
    ]
    db.saveSelection([...items, co2, presence], [...ids, 'airGap'])
    expect(Object.keys(versions())).toHaveLength(4)
  })

  it('stores only confirmed and selected items', () => {
    const secret = sensor('binary_sensor.private', 'presence:private', { selected: false })
    db.saveSelection([...items, secret, sensor('sensor.unassigned', null)], ids)
    expect(db.selection().items.map((i) => i.id)).toEqual(items.map((i) => i.id))
  })

  it.each([
    [[{ ...desk, role: 'solar' }], ['grid'], /role/],
    [[{ ...meter, role: 'grid#b' }], ['grid'], /role/],
    [[{ ...desk, role: 'presence:office@2' }], ['grid'], /role/],
    [[desk, { ...air, role: desk.role! }], ['presence:office'], /share/],
    [[desk], ['invented'], /story/],
    [[desk], ['constructor'], /story/],
  ])('refuses %j with %j and keeps the old selection', (bad, stories, message) => {
    const before = db.selection()
    expect(() => db.saveSelection(bad, stories)).toThrow(message)
    expect(db.selection()).toEqual(before)
  })
})

describe('owner actions', () => {
  const metrics = () => db.read(w).map((f) => f.metric)
  const flap = sensor('binary_sensor.flap', 'flap')

  it.each([
    ['doorbell', ['doorbell', 'quiet'], ['doorbell', 'grid']],
    ['quiet', ['doorbell', 'quiet'], ['doorbell', 'grid']],
    ['doorbell', ['doorbell'], ['grid']],
    ['grid', ['grid', 'gridNight'], ['doorbell', 'grid']],
    ['grid', ['grid'], ['doorbell']],
  ])('deleting %s from %j leaves the facts of %j', (id, ids, left) => {
    db.saveSelection([bell, meter, flap], ids)
    db.put(fact({ metric: 'doorbell' }), fact({ metric: 'grid' }))
    db.deleteStories([id])
    expect(metrics()).toEqual(left)
    expect(db.selection().ids).toEqual(ids.filter((i) => i !== id))
  })

  it('deletes every version of a story, and nothing of another room', () => {
    db.put(fact(), fact({ mappingVersion: 2 }), fact({ metric: 'presence:hall' }))
    db.deleteStories(['presence:office'])
    expect(metrics()).toEqual(['presence:hall'])
    expect(() => db.deleteStories(['invented'])).toThrow(/story/)
  })

  it('deletes several stories together, or none of them', () => {
    const path = join(folder, 'e.db')
    const file = openStore(path, clock.now)
    file.saveSelection([meter, bell], ['grid', 'gridNight', 'doorbell'])
    file.put(...['doorbell', 'grid', 'gridNight'].map((metric) => fact({ metric })))
    const before = [file.selection(), file.read(w)]
    const other = new Database(path)
    other.exec(`CREATE TRIGGER fail BEFORE DELETE ON facts WHEN old.metric = 'grid'
      BEGIN SELECT RAISE(ABORT, 'The disk failed'); END`)
    const changed = vi.fn()
    file.onChange(changed)
    // The facts of gridNight are deleted first, and must return.
    expect(() => file.deleteStories(['gridNight', 'grid'])).toThrow('The disk failed')
    expect([file.selection(), file.read(w)]).toEqual(before)
    expect(changed).not.toHaveBeenCalled()
    other.exec('DROP TRIGGER fail')
    other.close()
    file.deleteStories(['gridNight', 'grid'])
    expect(file.read(w).map((f) => f.metric)).toEqual(['doorbell'])
    expect(file.selection().ids).toEqual(['doorbell'])
    expect(changed).toHaveBeenCalledOnce()
    file.close()
  })

  it.each<[stored: string[], ids: string[], removed: string[]]>([
    [['grid', 'gridNight'], [], ['grid', 'gridNight']],
    [['grid', 'gridNight'], ['grid'], ['gridNight']],
    [['grid', 'gridNight'], ['gridNight'], []],
    [['grid'], [], ['grid']],
    [['gridNight'], [], []],
    [['doorbell:Front'], [], ['doorbell:Front', 'quiet:Front']],
    [['doorbell:Front'], ['quiet:Front'], []],
    [['airGap.occupied:Office', 'airGap.clear:Office'], ['air:Office'], ['airGap:Office']],
    [['airGap.occupied:Office', 'airGap.clear:Hall'], [], []],
    [[], ['grid'], []],
  ])('with facts of %j and the stories %j has the removed stories %j', (stored, ids, removed) => {
    db.saveSelection([], ids)
    // The dates and the version do not matter.
    db.put(...stored.map((metric) => fact({ metric, date: '2019-01-01', mappingVersion: 3 })))
    expect(db.removed()).toEqual(removed)
  })

  it('forgets a wrong choice when its facts are gone', () => {
    db.setZone(zone)
    db.saveSelection([meter, bell], ['grid', 'gridNight', 'doorbell'])
    db.put(fact({ metric: 'grid' }), fact({ metric: 'doorbell' }))
    db.matchInventory({ mode: 'registry', items: [bell] })
    expect(db.status().review).toEqual([meter.id])
    db.deleteStories(['grid'])
    expect(db.selection().items).toHaveLength(2)
    db.deleteStories(['gridNight'])
    expect(db.selection()).toMatchObject({ items: [{ id: bell.id }], review: [] })
    expect(db.selection().versions).toEqual({ doorbell: { version: 1, start: '' } })
  })

  it('keeps an item, and the version of a scope, while facts of it remain', () => {
    db.setZone(zone)
    db.saveSelection([desk, air, bell, flap], ['presence:office', 'air:office', 'doorbell', 'flap'])
    db.put(fact({ metric: 'air:office' }), fact({ metric: 'doorbell' }))
    // The air story is deselected, and the doorbell removed. The facts of both stay.
    db.saveSelection([desk, air, flap], ['presence:office', 'flap'])
    db.deleteStories(['presence:office'])
    db.deleteStories(['flap'])
    expect(db.selection().items.map((i) => i.id)).toEqual([air.id])
    expect(db.selection().versions).toEqual({
      'presence:office': { version: 1, start: '' },
      doorbell: { version: 2, start: '2026-12-15' },
    })
  })

  it('knows the dates of a pause, however short, and of one that goes on', () => {
    clock.time = w.start
    db.pause()
    db.resume()
    const [before, after] = [dayOf('2026-12-13'), dayOf('2026-12-15')]
    expect([before, w, after].map(db.pausedIn)).toEqual([false, true, false])
    clock.time = w.end - 1
    db.pause()
    expect([before, w, after].map(db.pausedIn)).toEqual([false, true, true])
  })

  it('keeps a pause and the selection in the file', () => {
    const path = join(folder, 'a.db')
    const first = openStore(path, clock.now)
    first.saveSelection([desk], ['presence:office'])
    first.pause()
    first.close()
    const second = openStore(path, clock.now)
    expect(second.status().state).toBe('paused')
    second.resume()
    expect(second.status().state).toBe('connecting')
    expect(second.selection().items).toHaveLength(1)
    second.close()
  })

  it('leaves no deleted data readable in the file', () => {
    const path = join(folder, 'b.db')
    const file = openStore(path, clock.now)
    const secret = sensor('binary_sensor.secretentity', 'presence:secretroom', {
      label: 'Secretlabel',
    })
    file.saveSelection([secret], ['presence:secretroom'])
    const dates = Array.from({ length: 300 }, (_, i) =>
      Temporal.PlainDate.from('2025-01-01').add({ days: i }).toString(),
    )
    file.put(...dates.map((date) => fact({ metric: 'presence:secretroom', date })))
    const has = (word: string) => readFileSync(path, 'latin1').includes(word)
    expect(has('2025-05-05')).toBe(true)
    file.deleteStories(['presence:secretroom'])
    expect(has('2025-')).toBe(false)
    const words = ['secretroom', 'secretentity', 'Secretlabel']
    expect(words.filter(has)).toEqual([])
    file.saveSelection([secret], ['presence:secretroom'])
    expect(words.filter(has)).toEqual(words)
    file.reset()
    expect(words.filter(has)).toEqual([])
    expect(file.status()).toMatchObject({ state: 'idle', earliest: null })
    file.close()
  })
})

it('sorts in memory, because a read-only container has no temporary folder', () => {
  const exec = vi.spyOn(Database.prototype, 'exec')
  const own = openStore(':memory:')
  const file = exec.mock.contexts.at(-1) as Database
  expect(file.prepare('PRAGMA temp_store').get()).toEqual({ temp_store: 2 })
  own.close()
  exec.mockRestore()
})

it('refuses a database of a newer version, and leaves it alone', () => {
  const path = join(folder, 'c.db')
  openStore(path).close()
  const bytes = readFileSync(path)
  // The schema version is a big-endian number at byte 60 of the file.
  expect(bytes.readUInt32BE(60)).toBe(1)
  bytes.writeUInt32BE(2, 60)
  const newer = join(folder, 'd.db')
  writeFileSync(newer, bytes)
  expect(() => openStore(newer)).toThrow(/newer/)
  expect(readFileSync(newer)).toEqual(bytes)
})

it('shows an empty store as idle', () => {
  expect(db.status()).toEqual({
    state: 'idle',
    lastCheck: null,
    lastImport: null,
    earliest: null,
    failedDates: [],
    review: [],
  })
  expect(factsOn(db, '2026-12-14')).toEqual({})
})
