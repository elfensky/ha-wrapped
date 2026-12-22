import { rmSync } from 'node:fs'
import { join } from 'node:path'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
  type MockInstance,
} from 'vitest'
import { connect, type Item } from '../src/ha.ts'
import type { Fact } from '../src/measure.ts'
import { openStore, type Store } from '../src/store.ts'
import type { Period } from '../src/time.ts'
import type { Recap, Setup } from '../web/api.ts'
import { boot, folder, get, post, server, stop } from './fake-service.ts'
import { at, FakeClock, FakeHouse, sensor, zone } from './fake-source.ts'

vi.mock('../src/ha.ts', async (original) => ({
  ...(await original<typeof import('../src/ha.ts')>()),
  connect: vi.fn<typeof connect>(),
}))
vi.mock('../src/store.ts', async (original) => {
  const actual = await original<typeof import('../src/store.ts')>()
  return { ...actual, openStore: vi.fn(actual.openStore) }
})

const NOW = '2026-12-22T10:00'
const desk = sensor('binary_sensor.desk', null, { area: 'Office', label: 'Desk' })
const air = sensor('sensor.air', null, { area: 'Office', label: 'Air', kind: 'co2', unit: 'ppm' })
const bell = sensor('event.bell', null, { label: 'Front bell', kind: 'doorbell' })
const meter = sensor('sensor.meter', null, { label: 'Meter', kind: 'energy', unit: 'kWh' })
const plug = sensor('sensor.plug', null, { label: 'Plug', kind: 'power', unit: 'W' })
const task = sensor('ai_task.fictional', null, { label: 'Fictional AI', kind: 'other' })
const bellId = 'doorbell:Front bell'
const storedBell = { ...bell, role: bellId }

let house: FakeHouse
let warn: MockInstance<typeof console.warn>
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: at(NOW) })
  vi.clearAllMocks()
  house = new FakeHouse(new FakeClock(NOW), desk, air, bell, meter, plug, task)
  vi.mocked(connect).mockImplementation(house.open)
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  expect(warn).not.toHaveBeenCalled()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const store = () => vi.mocked(openStore).mock.results.at(-1)!.value as Store
const inventory = async () => (await get('/api/inventory')).json as Setup
const recap = async (period: Period = 'week', anchor = '') =>
  (await get(`/api/recap?${new URLSearchParams({ period, anchor })}`)).json as Recap
/** What the page sends for a device. */
const chosen = (item: Item, more: Partial<Item> = {}) => ({ ...item, selected: true, ...more })
const save = (items: unknown[], ids: string[]) => post('/api/selection', { items, ids })
const fact = (metric: string, date: string, more: Partial<Fact> = {}): Fact => ({
  metric,
  date,
  mappingVersion: 1,
  numerator: 1,
  denominator: null,
  validSeconds: 86_400,
  expectedSeconds: 86_400,
  quality: 'observed',
  ...more,
})

describe('inventory', () => {
  it('names the home, its devices and the AI Tasks, with nothing selected', async () => {
    await boot('standalone')
    const setup = await inventory()
    expect(store().zone()).toBe(zone)
    expect(setup).toMatchObject({
      name: 'Fictional House',
      zone,
      demo: false,
      mode: 'registry',
      ids: [],
      providers: [{ id: task.id, label: task.label }],
      status: { state: 'idle', review: [] },
    })
    expect(setup.items.map((i) => [i.id, i.selected])).toEqual(
      house.inventory.map((i) => [i.id, false]),
    )
  })

  it('uses one connection for requests at the same time, and closes it', async () => {
    await boot('standalone')
    const { promise, resolve } = Promise.withResolvers<void>()
    house.delay = promise
    let requests = 0
    server.on('request', () => requests++)
    const replies = Promise.all([inventory(), inventory(), inventory()])
    await vi.waitUntil(() => requests === 3)
    resolve()
    await replies
    expect(house.connections).toEqual([{ alive: false }])
    await inventory()
    expect(house.connections).toEqual([{ alive: false }, { alive: false }])
  })

  it('can store another time zone than the live collection has, which then starts again', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: at(NOW) })
    await boot('standalone')
    await save([chosen(bell)], [bellId])
    await vi.waitFor(() => expect(store().connected).toBe(true))
    const live = house.connection
    house.zone = 'Asia/Tokyo'
    await inventory()
    // The connection of the collector still has the zone of its start.
    expect([store().zone(), live.alive]).toEqual(['Asia/Tokyo', true])
    vi.advanceTimersByTime(30_000)
    await vi.waitFor(() => expect(live.alive).toBe(false))
    await vi.waitFor(() => expect(store().connected).toBe(true))
    expect(store().zone()).toBe('Asia/Tokyo')
  })

  it('follows a renamed device, and asks about a lost one, in the items and the status', async () => {
    await boot('standalone')
    await save([chosen(desk), chosen(bell)], ['presence:Office', bellId])
    house.inventory = [{ ...desk, id: 'binary_sensor.renamed' }]
    const { items, status } = await inventory()
    expect(items.map((i) => [i.id, i.selected])).toEqual([
      ['binary_sensor.renamed', true],
      [bell.id, true],
    ])
    expect(status.review).toEqual([bell.id])
  })
})

describe('selection', () => {
  it('takes the facts of a device from Home Assistant, and only the choice from the page', async () => {
    await boot('standalone')
    const choice = { label: 'Own label', area: 'Study', role: 'presence:Study' }
    const forged = { ...chosen(desk), kind: 'energy', unit: 'kWh', secret: 1, ...choice }
    const reply = await save([forged], ['presence:Study'])
    expect([reply.status, reply.json]).toEqual([200, null])
    const { id, registryId } = desk
    expect(store().selection()).toMatchObject({
      ids: ['presence:Study'],
      items: [{ id, registryId, kind: 'presence', unit: null, ...choice }],
    })
    expect(JSON.stringify(store().selection())).not.toContain('secret')
  })

  it('does not take a power sensor for a grid meter because the page says so', async () => {
    await boot('standalone')
    const forged = { ...chosen(plug), kind: 'energy', unit: 'kWh', role: 'grid' }
    const reply = await save([forged], ['grid'])
    expect([reply.status, reply.json]).toEqual([400, { error: 'A chosen story is not ready' }])
    expect(store().selection().items).toEqual([])
  })

  it('keeps an absent device apart from a new one with its old name', async () => {
    await boot('standalone')
    await save([chosen(bell)], [bellId])
    house.inventory = [{ ...bell, registryId: 'reg-stranger', label: 'Garden bell' }]
    const [stranger, absent] = (await inventory()).items
    expect([stranger!.selected, absent!.selected]).toEqual([false, true])
    expect((await save([absent], [bellId])).status).toBe(200)
    expect(store().selection().items).toMatchObject([{ registryId: bell.registryId }])
  })

  it.each<[string, unknown, unknown]>([
    ['an unknown device', [chosen({ ...desk, id: 'binary_sensor.other' })], []],
    ['a device with another registry id', [chosen({ ...desk, registryId: 'reg-other' })], []],
    ['a device that is named twice', [chosen(meter, { role: 'grid' }), chosen(meter)], []],
    ['no list of devices', { length: 1 }, []],
    ['a device that is no object', ['binary_sensor.desk'], []],
    ['a selected flag that is a text', [{ ...desk, selected: 'true' }], []],
    ['a role that is a number', [chosen(desk, { role: 1 as never })], []],
    ['a role that is too long', [chosen(desk, { role: `presence:${'x'.repeat(1001)}` })], []],
    ['a role of no kind', [chosen(desk, { role: 'camera:Office' })], ['presence:Office']],
    ['a label that is too long', [chosen(desk, { label: 'x'.repeat(1001) })], []],
    ['a label that is missing', [chosen(desk, { label: undefined })], []],
    ['an area that is an object', [chosen(desk, { area: {} as never })], []],
    ['a profile that is a text', [chosen(plug, { profile: '10' as never })], []],
    ['a profile without numbers', [chosen(plug, { profile: { startWatts: 1 } as never })], []],
    ['a story without a device', [], ['grid']],
    ['an unknown story', [chosen(desk)], ['constructor']],
    ['a story that is no text', [chosen(desk)], [1]],
    ['no list of stories', [chosen(desk)], 'presence:Office'],
  ])('refuses %s, and stores nothing', async (_, items, ids) => {
    await boot('standalone')
    const reply = await post('/api/selection', { items, ids })
    expect(reply.status).toBe(400)
    expect(reply.json).toEqual({ error: expect.any(String) as string })
    expect(store().selection()).toMatchObject({ items: [], ids: [] })
  })

  it('starts the collector at once, and the recap has the retained days', async () => {
    house.past(bell, { '2026-12-01T08:00': 'available', '2026-12-16T09:00': 'press' })
    await boot('standalone')
    await inventory()
    expect((await save([chosen(bell)], [bellId])).status).toBe(200)
    await vi.waitFor(() => expect(store().status().lastImport).not.toBeNull())
    const { status, stories, ids } = await recap('week', '2026-12-16')
    expect(status.state).toBe('collecting')
    expect(ids).toEqual([bellId])
    expect(stories).toMatchObject([
      { id: bellId, value: 1, quality: 'estimated', source: 'Front bell' },
    ])
  })

  it('stays readable after a restart without Home Assistant', async () => {
    const database = join(folder, 'restart.db')
    onTestFinished(() => rmSync(database, { force: true }))
    await boot('standalone', { database })
    await inventory()
    await save([chosen(bell)], [bellId])
    store().put(fact(bellId, '2026-12-16'))
    await stop()
    house.drop()
    await boot('standalone', { database })
    await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce())
    warn.mockClear()
    expect(await recap('week', '2026-12-16')).toMatchObject({
      ids: [bellId],
      status: { state: 'offline' },
      stories: [{ id: bellId, value: 1 }],
    })
  })
})

describe('recap', () => {
  /** A stored home that Home Assistant does not disturb. */
  async function home(ids: string[], items: Item[], ...facts: Fact[]) {
    vi.mocked(connect).mockReturnValue(new Promise(() => {}))
    await boot('standalone')
    store().setZone(zone)
    store().saveSelection(items, ids)
    store().put(...facts)
  }

  it('leads to the setup before a time zone is known', async () => {
    await boot('standalone')
    expect(await recap()).toMatchObject({
      ids: [],
      removed: [],
      stories: [],
      previous: null,
      next: null,
      demo: false,
      status: { state: 'idle' },
    })
  })

  it('has the dates of the period, clipped at the last completed day', async () => {
    await home([bellId], [storedBell], fact(bellId, '2026-12-02'), fact(bellId, '2026-12-21'))
    expect(await recap()).toMatchObject({
      period: 'week',
      from: '2026-12-21',
      to: '2026-12-21',
      today: '2026-12-22',
      zone,
      previous: '2026-12-15',
      next: null,
      ids: [bellId],
      stories: [{ id: bellId, value: 1 }],
    })
    expect(await recap('week', '2026-12-15')).toMatchObject({
      from: '2026-12-14',
      to: '2026-12-20',
      previous: '2026-12-08',
      next: '2026-12-22',
      stories: [],
    })
    expect(await recap('week', '2026-12-02')).toMatchObject({ previous: null })
    // The same day of the next week is still to come.
    expect(await recap('week', '2026-12-18')).toMatchObject({ next: '2026-12-22' })
    expect(await recap('month', '2026-11-30')).toMatchObject({ next: '2026-12-22' })
  })

  it('has no end before the first completed day', async () => {
    vi.setSystemTime(at('2026-12-21T10:00'))
    await home([bellId], [storedBell])
    expect(await recap()).toMatchObject({ from: '2026-12-21', to: null, previous: null })
  })

  it('uses the date of the home, not that of UTC', async () => {
    vi.setSystemTime(at('2026-12-22T00:30'))
    await home([bellId], [storedBell])
    expect((await recap()).today).toBe('2026-12-22')
  })

  it('compares with the same days before', async () => {
    const days = Array.from({ length: 13 }, (_, i) => `2026-12-${String(i + 1).padStart(2, '0')}`)
    await home([bellId], [storedBell], ...days.map((date) => fact(bellId, date)))
    store().put(fact(bellId, '2026-11-30', { numerator: 3 }))
    expect((await recap('week', '2026-12-09')).stories).toMatchObject([{ value: 7, previous: 9 }])
  })

  it('has only chosen stories, and removed ones with days', async () => {
    await home([bellId], [storedBell], fact(bellId, '2026-12-21'), fact('grid', '2026-12-21'))
    const { stories, removed } = await recap()
    expect(removed).toEqual(['grid'])
    // One doorbell also tells `quiet`, which the owner did not choose.
    expect(stories.map(({ id, source }) => [id, source])).toEqual([
      ['grid', ''],
      [bellId, 'Front bell'],
    ])
  })

  it('names the devices of the present setup only', async () => {
    await home([bellId], [storedBell], fact(bellId, '2026-12-14'))
    const next = { ...storedBell, id: 'event.next', registryId: 'reg-next', label: 'New bell' }
    store().saveSelection([next], [bellId])
    const stories = async () => (await recap('week', '2026-12-14')).stories
    // Every stored day is from the bell before this one.
    const earlier = { id: `${bellId}@1`, source: '' }
    expect(await stories()).toMatchObject([earlier])
    store().put(fact(bellId, '2026-12-15', { mappingVersion: 2 }))
    expect(await stories()).toMatchObject([{ id: bellId, source: 'New bell' }, earlier])
  })

  it('takes the newest days of a removed story for its last setup', async () => {
    await home([bellId], [storedBell], fact(bellId, '2026-12-07'))
    store().put(fact(bellId, '2026-12-15', { mappingVersion: 2 }))
    // This also starts a version, which can never have a day.
    store().saveSelection([], [])
    const ids = async (day: string) => (await recap('week', day)).stories.map((s) => s.id)
    const quiet = 'quiet:Front bell'
    expect(await ids('2026-12-14')).toEqual([bellId, quiet])
    expect(await ids('2026-12-07')).toEqual([`${bellId}@1`, `${quiet}@1`])
  })

  it('names both devices of a story, and the last import', async () => {
    const items = [
      { ...desk, role: 'presence:Office#desk' },
      { ...air, role: 'co2:Office' },
    ]
    const parts = ['airGap.occupied:Office', 'airGap.clear:Office']
    const facts = parts.map((metric) => fact(metric, '2026-12-21', { denominator: 1 }))
    await home(['airGap:Office'], items, ...facts)
    store().finishImport(at('2026-12-22T03:15'), [])
    expect((await recap()).stories).toMatchObject([
      { source: 'Desk, Air', lastImport: '2026-12-22T02:15:00.000Z' },
    ])
  })

  // The second day is older than ten years, and expires in the next daily job.
  it.each<[Period, string]>([
    ['month', '2016-12-25'],
    ['quarter', '2016-12-20'],
    ['year', '2016-12-25'],
    ['year', '2016-12-20'],
    ['decade', '2016-12-20'],
  ])('accepts each of its own links back to the first day, by %s to %s', async (period, first) => {
    await home([bellId], [storedBell], fact(bellId, first))
    let shown = await recap(period, '2026-01-05')
    let steps = 0
    for (; shown.previous !== null; steps++) {
      const reply = await get(`/api/recap?period=${period}&anchor=${shown.previous}`)
      expect([shown.previous, reply.status]).toEqual([shown.previous, 200])
      shown = reply.json as Recap
    }
    expect(steps).toBeGreaterThan(0)
    expect(shown.from <= first && shown.to! >= first).toBe(true)
  })

  it.each([
    '?anchor=',
    '?period=day&anchor=',
    '?period=constructor&anchor=',
    '?period=week&anchor=2026-02-30',
    '?period=week&anchor=2026-12-23',
    '?period=week&anchor=2016-12-21',
    '?period=week&anchor=-271821-04-20',
    '?period=week&anchor=2026-W51-2',
    '?period=week&anchor=2026-12-15T00:00',
    '?period=week&anchor=2026-12-15%5Bu-ca=hebrew%5D',
    '?period=week&anchor=today',
  ])('refuses %s', async (query) => {
    await home([bellId], [storedBell])
    const reply = await get(`/api/recap${query}`)
    expect(reply.status).toBe(400)
    expect(reply.json).toEqual({ error: expect.any(String) as string })
  })
})

describe('owner actions', () => {
  async function home() {
    await boot('standalone')
    await inventory()
    const items = [chosen(meter, { role: 'grid' }), chosen(bell)]
    expect((await save(items, ['grid', 'gridNight', bellId])).status).toBe(200)
    for (const metric of ['grid', 'gridNight', bellId])
      store().put(fact(metric, '2026-12-16', { denominator: 1 }))
  }
  const stories = async () => (await recap('week', '2026-12-16')).stories.map((s) => s.id)

  it('pause and resume', async () => {
    await home()
    expect((await post('/api/pause', { paused: true })).json).toBeNull()
    expect((await recap()).status.state).toBe('paused')
    expect((await post('/api/pause', { paused: 'false' })).status).toBe(400)
    expect((await post('/api/pause', {})).status).toBe(400)
    expect((await post('/api/pause', { paused: false })).status).toBe(200)
    await vi.waitFor(async () => expect((await recap()).status.state).toBe('collecting'))
  })

  it('delete all named stories, or none', async () => {
    await home()
    for (const ids of [['grid', 'nonsense'], ['grid', 1], ['grid', 'gridNight@1'], [], 'grid', {}])
      expect((await post('/api/delete', { ids })).status).toBe(400)
    expect(await stories()).toEqual(['grid', 'gridNight', bellId])
    expect((await post('/api/delete', { ids: ['grid', 'gridNight'] })).json).toBeNull()
    expect(await stories()).toEqual([bellId])
    expect(store().selection()).toMatchObject({ ids: [bellId], items: [{ id: bell.id }] })
  })

  it('reset only after a confirmation', async () => {
    await home()
    for (const body of [{}, { confirm: true }, { confirm: 'yes' }, { confirm: ['reset'] }])
      expect((await post('/api/reset', body)).status).toBe(400)
    expect(await stories()).toHaveLength(3)
    expect((await post('/api/reset', { confirm: 'reset' })).json).toBeNull()
    expect(store().zone()).toBeNull()
    expect(await recap()).toMatchObject({ ids: [], removed: [], stories: [] })
  })

  it('can save again after a reset, also from a page that stayed open', async () => {
    await home()
    await vi.waitFor(() => expect(store().status().state).toBe('collecting'))
    await post('/api/reset', { confirm: 'reset' })
    const { opens } = house
    expect((await save([chosen(bell)], [bellId])).status).toBe(200)
    // One to read the home again, one of the collector.
    await vi.waitFor(() => expect(house.opens).toBe(opens + 2))
    expect(store().zone()).toBe(zone)
  })
})
