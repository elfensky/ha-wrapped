import { describe, it, expect, vi } from 'vitest'
import { boot, get, post, own } from './fake-service.ts'
import { energyReports } from '../src/energy-service.ts'
import { openStore } from '../src/store.ts'
import { meter, zone } from './fake-source.ts'
import { WrongToken, type Source } from '../src/ha.ts'
import { saveSelection } from '../src/setup.ts'

function example() {
  const store = openStore(':memory:')
  store.setZone(zone)
  saveSelection(store, [{ ...meter, selected: true, kind: 'energy' }], ['grid'])
  const close = vi.fn()
  const energySums = vi.fn(async () => ({}))
  const open = vi.fn(async () => ({ info: { zone }, energySums, close }) as unknown as Source)
  const reports = energyReports(
    {
      meters: [],
      grid: meter.id,
      rate: { day: 0.4, night: 0.2, start: 7, end: 22, weekdaysOnly: false },
    },
    store,
    open,
  )
  return { reports, open, store, energySums, close }
}

describe('Energy reports', () => {
  it('distinguishes rejected credentials from a temporary failure', async () => {
    const { open, reports, store } = example()
    try {
      open.mockRejectedValueOnce(new WrongToken())
      await expect(reports.costs()).rejects.toMatchObject({
        status: 502,
        message: expect.stringContaining('rejected the access token'),
      })
    } finally {
      store.close()
    }
  })
  it('combines concurrent reads, closes the source and forgets the cache on owner changes', async () => {
    const { reports, open, store, energySums, close } = example()
    try {
      const [a, b] = await Promise.all([reports.costs(), reports.costs()])
      expect(a.months).toHaveLength(12)
      expect(b.grid.total.kwh).toBeNull()
      expect(energySums).toHaveBeenCalledTimes(12)
      expect(close).toHaveBeenCalledTimes(1)
      store.pause()
      await expect(reports.costs()).rejects.toMatchObject({ status: 409 })
      store.resume()
      await reports.costs()
      expect(open).toHaveBeenCalledTimes(2)
      store.reset()
      await expect(reports.costs()).rejects.toMatchObject({ status: 409 })
      expect(open).toHaveBeenCalledTimes(2)
    } finally {
      store.close()
    }
  })
  it('discards an unfinished read if the owner pauses', async () => {
    const { reports, store, energySums } = example()
    energySums.mockImplementationOnce(async () => {
      store.pause()
      return {}
    })
    try {
      await expect(reports.costs()).rejects.toMatchObject({ status: 409 })
      expect(energySums).toHaveBeenCalledTimes(1)
    } finally {
      store.close()
    }
  })
  it('returns a full fictional year without sending observations or ids to the page', async () => {
    await boot('demo')
    const response = await get('/api/costs')
    expect(response.status).toBe(200)
    expect(response.json).toMatchObject({ demo: true, months: expect.any(Array) })
    expect(response.text).not.toContain('sensor.')
    const solar = await post('/api/solar', { panels: 8, battery: 4, watts: 455 })
    expect(solar.json).toMatchObject({
      panels: 8,
      battery: 4,
      watts: 455,
      results: expect.any(Object),
    })
    expect(solar.text).not.toContain('"profile":')
    for (const body of [
      { panels: 1.5 },
      { battery: -1 },
      { watts: null },
      { watts: 2000 },
      { grid: 'sensor.fake' },
    ]) {
      expect((await post('/api/solar', body)).status).toBe(400)
    }
    expect((await post('/api/solar', {}, own() + 'x')).status).toBe(403)
  })
  it('keeps the reports off for a home without a file', async () => {
    await boot('standalone')
    expect((await get('/api/costs')).status).toBe(404)
    expect((await post('/api/solar')).status).toBe(404)
  })
})
