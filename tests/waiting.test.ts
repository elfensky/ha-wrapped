// What a change of the owner does to a request that still waits for Home Assistant.
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { connect } from '../src/ha.ts'
import { openStore, type Store } from '../src/store.ts'
import type { Setup } from '../web/api.ts'
import { boot, folder, get, post, server, stop } from './fake-service.ts'
import { FakeClock, FakeHouse, sensor, zone } from './fake-source.ts'

vi.mock('../src/ha.ts', async (original) => ({
  ...(await original<typeof import('../src/ha.ts')>()),
  connect: vi.fn<typeof connect>(),
}))
vi.mock('../src/store.ts', async (original) => {
  const actual = await original<typeof import('../src/store.ts')>()
  return { ...actual, openStore: vi.fn(actual.openStore) }
})

const bell = sensor('event.bell', null, { label: 'Front bell', kind: 'doorbell' })
const meter = sensor('sensor.meter', null, { label: 'Meter', kind: 'energy', unit: 'kWh' })
const task = sensor('ai_task.fictional', null, { label: 'Fictional AI', kind: 'other' })
const bellId = 'doorbell:Front bell'
const items = [
  { ...bell, selected: true },
  { ...meter, selected: true, role: 'grid' },
]

let house: FakeHouse
beforeEach(() => {
  vi.clearAllMocks()
  house = new FakeHouse(new FakeClock('2026-12-22T10:00'), bell, meter, task)
  vi.mocked(connect).mockImplementation(house.open)
})

const store = () => vi.mocked(openStore).mock.results.at(-1)!.value as Store
const save = () => post('/api/selection', { items, ids: [bellId, 'grid'] })
const saveNothing = () => post('/api/selection', { items: [], ids: [] })
const preview = (chosen: unknown[] = items) =>
  post('/api/preview', { items: chosen, question: 'Why?', provider: task.id })
const reset = () => post('/api/reset', { confirm: 'reset' })
const deletion = () => post('/api/delete', { ids: ['grid'] })

/** Starts a request, and returns when it waits for Home Assistant. The next one does not wait. */
async function waiting<T>(request: () => Promise<T>) {
  const { promise, resolve } = Promise.withResolvers<void>()
  const { opens } = house
  house.delay = promise
  const reply = request()
  await vi.waitUntil(() => house.opens > opens)
  house.delay = null
  return { reply, go: resolve }
}

/** A stored setup without a known inventory, as after a restart with a page that stayed open. */
async function restarted() {
  const database = join(folder, 'waiting.db')
  onTestFinished(async () => {
    await stop()
    rmSync(database, { force: true })
  })
  await boot('standalone', { database })
  expect((await save()).status).toBe(200)
  // Without a pause, the collector would also connect.
  await post('/api/pause', { paused: true })
  await stop()
  await boot('standalone', { database })
}

describe('a reset', () => {
  it.each<[string, () => ReturnType<typeof get>]>([
    ['an inventory read', () => get('/api/inventory')],
    ['a save', save],
    ['a preview', preview],
    ['a preview without devices', () => preview([])],
  ])('stays complete when %s was waiting', async (_, request) => {
    await boot('standalone')
    const { reply, go } = await waiting(request)
    expect((await reset()).status).toBe(200)
    go()
    expect((await reply).status).toBe(409)
    expect(store().zone()).toBeNull()
    expect(store().selection()).toMatchObject({ items: [], ids: [] })
  })

  it('leads to a new read, which the end of the older one does not disturb', async () => {
    await boot('standalone')
    const old = await waiting(() => get('/api/inventory'))
    await reset()
    const next = await waiting(() => get('/api/inventory'))
    expect(house.opens).toBe(2)
    old.go()
    expect((await old.reply).status).toBe(409)
    let arrived = false
    server.once('request', () => (arrived = true))
    const third = get('/api/inventory')
    await vi.waitUntil(() => arrived)
    next.go()
    const replies = await Promise.all([next.reply, third])
    expect(replies.map((r) => (r.json as Setup).zone)).toEqual([zone, zone])
    expect(house.opens).toBe(2)
  })
})

describe('a save or a deletion', () => {
  it('is not undone by an older save that was waiting', async () => {
    await restarted()
    const { reply, go } = await waiting(save)
    expect((await deletion()).status).toBe(200)
    go()
    expect((await reply).status).toBe(409)
    expect(store().selection().ids).toEqual([bellId])
  })

  it.each([
    ['save', saveNothing, items],
    ['deletion', deletion, items],
    ['deletion', deletion, []],
  ])('ends an older preview that was waiting, by a %s', async (_, change, chosen) => {
    await restarted()
    const { reply, go } = await waiting(() => preview(chosen))
    expect((await change()).status).toBe(200)
    go()
    expect((await reply).status).toBe(409)
    expect((await post('/api/suggest', {})).status).toBe(409)
  })

  it('does not end an inventory read, which shows the new setup', async () => {
    await restarted()
    const { reply, go } = await waiting(() => get('/api/inventory'))
    await deletion()
    go()
    expect((await reply).json).toMatchObject({ ids: [bellId] })
  })
})
