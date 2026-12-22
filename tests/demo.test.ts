import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { needs, split } from '../src/catalogue.ts'
import type { Period } from '../src/time.ts'
import type { Recap, Setup } from '../web/api.ts'
import { boot, get, post, stop } from './fake-service.ts'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-23T11:00Z') })
  // Nothing in the demo has a reason to use the network.
  vi.stubGlobal('fetch', vi.fn())
  vi.stubGlobal('WebSocket', vi.fn())
})
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled()
  expect(WebSocket).not.toHaveBeenCalled()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const inventory = async () => (await get('/api/inventory')).json as Setup
const recap = async (period: Period = 'week', anchor = '') =>
  (await get(`/api/recap?${new URLSearchParams({ period, anchor })}`)).json as Recap
const kinds = (ids: string[]) => ids.map((id) => split(id)[0])
const storyOf = ({ stories }: Recap, kind: string) => stories.find((s) => split(s.id)[0] === kind)!
const number = expect.any(Number) as number

describe('the fictional home', () => {
  it('tells all eleven stories in every period, and says that it is a demo', async () => {
    await boot('demo')
    for (const period of ['week', 'month', 'quarter', 'year', 'decade'] as const) {
      const reply = await recap(period)
      expect(reply).toMatchObject({ demo: true, today: '2026-12-23', status: { review: [] } })
      expect(kinds(reply.ids)).toEqual(Object.keys(needs))
      expect(kinds(reply.stories.map((s) => s.id))).toEqual(Object.keys(needs))
      for (const { id, value, source } of reply.stories) {
        expect([id, value]).toEqual([id, number])
        expect([id, source]).not.toEqual([id, ''])
      }
    }
  })

  it('compares a week with the one before', async () => {
    await boot('demo')
    for (const { id, previous } of (await recap()).stories)
      expect([id, previous]).toEqual([id, number])
  })

  it('goes back more than a year, and then stops', async () => {
    await boot('demo')
    const year = await recap('year', '2025-12-01')
    expect(storyOf(year, 'grid').value).toBeGreaterThan(0)
    expect(year.status.earliest! < '2025-12-23').toBe(true)
    expect(year.previous).toBeNull()
  })

  it('has a gap, a partial day and an estimate', async () => {
    await boot('demo')
    const { bins, coverage } = storyOf(await recap('month', '2026-11-30'), 'grid')
    expect(bins.filter((b) => b.value === null)).toHaveLength(2)
    expect(coverage).toBeLessThan(100)
    // The home was offline in the afternoon of 7 December, so no story has the whole day.
    for (const { id, bins } of (await recap('month')).stories)
      if (!id.startsWith('motionNights'))
        expect([id, bins.flatMap((b) => (b.complete ? [] : [b.label]))]).toEqual([id, ['7']])
    expect(storyOf(await recap(), 'cycles').quality).toBe('estimated')
    expect(storyOf(await recap(), 'grid').quality).toBe('observed')
  })

  it('has whole days, also on that of a clock change', async () => {
    vi.setSystemTime(Date.parse('2026-11-01T11:00Z'))
    await boot('demo')
    const { stories } = await recap('week', '2026-10-25')
    expect(stories).toHaveLength(11)
    for (const { id, bins } of stories)
      expect([id, bins.every((b) => b.complete)]).toEqual([id, true])
  })

  it('has fictional devices for the wizard, and nobody to ask', async () => {
    await boot('demo')
    const { items, providers, demo, mode, ids } = await inventory()
    expect({ providers, demo, mode }).toEqual({ providers: [], demo: true, mode: 'registry' })
    expect(ids).toHaveLength(11)
    expect(new Set(items.map((i) => i.selected))).toEqual(new Set([true, false]))
    const chosen = items.filter((i) => i.selected)
    const request = { items: chosen, question: '', provider: 'ai_task.fictional' }
    expect((await post('/api/preview', request)).status).toBe(400)
    expect((await post('/api/suggest', {})).status).toBe(409)
  })
})

describe('changes of the demo', () => {
  it('follow the rules of a real save, and last until a restart', async () => {
    await boot('demo')
    const { items } = await inventory()
    const chosen = items.filter((i) => i.role === 'grid')
    expect((await post('/api/selection', { items: chosen, ids: ['flap'] })).status).toBe(400)
    expect((await post('/api/selection', { items: chosen, ids: ['grid'] })).status).toBe(200)
    expect(await recap()).toMatchObject({ ids: ['grid'], removed: [], stories: [{ id: 'grid' }] })
    expect((await inventory()).items.filter((i) => i.selected)).toHaveLength(1)
    await stop()
    await boot('demo')
    expect((await recap()).ids).toHaveLength(11)
  })

  it('keep one of a story that is named twice', async () => {
    await boot('demo')
    const { items } = await inventory()
    await post('/api/selection', { items: items.filter((i) => i.selected), ids: ['grid', 'grid'] })
    expect((await recap()).ids).toEqual(['grid'])
  })

  it('pause, delete and reset', async () => {
    await boot('demo')
    await post('/api/pause', { paused: true })
    expect((await recap()).status.state).toBe('paused')
    await post('/api/pause', { paused: false })
    expect((await recap()).status.state).toBe('collecting')
    await post('/api/delete', { ids: ['grid', 'gridNight'] })
    expect((await recap()).ids).toHaveLength(9)
    expect((await post('/api/reset', { confirm: 'reset' })).status).toBe(200)
    expect((await recap()).ids).toHaveLength(11)
  })
})
