import { describe, expect, it } from 'vitest'
import { parseEnergy } from '../src/energy-config.ts'
import { costsOf } from '../src/costs.ts'
import type { EnergyConfig, Hour } from '../src/energy-types.ts'

const config: EnergyConfig = {
  grid: 'sensor.incoming',
  rate: {
    day: 0.4,
    night: 0.23,
    start: 7,
    end: 11,
    second: { start: 17, end: 22 },
    weekdaysOnly: false,
  },
  meters: [
    { id: 'sensor.desk', name: 'Desk', room: 'Studio' },
    { id: 'sensor.lamp', name: 'Lamp', room: 'Studio' },
    { id: 'sensor.pump', name: 'Pump', room: 'Shed' },
  ],
}
const first: Hour = {
  month: '2026-01',
  date: '2026-01-31',
  hour: 18,
  dayRate: true,
  grid: 6,
  meters: [2, 1, null],
}
const hours = [
  first,
  { ...first, dayRate: false, hour: 23, grid: 4, meters: [1, null, null] },
  {
    ...first,
    month: '2026-02',
    date: '2026-02-01',
    hour: 0,
    dayRate: false,
    grid: null,
    meters: [0, 0, null],
  },
]

describe('Metered costs', () => {
  it('uses the price of each hour and sums only the selected child meters in a room', () => {
    const report = costsOf(hours, config, 'UTC', false)
    expect(report.months).toEqual(['2026-01', '2026-02'])
    expect(report.grid.total).toMatchObject({ kwh: 10, hours: 2, expected: 3 })
    expect(report.grid.total.cost).toBeCloseTo(3.32)
    const room = report.rooms.find((r) => r.name === 'Studio')!
    expect(room.total).toMatchObject({ kwh: 4, hours: 5, expected: 6 })
    expect(room.total.cost).toBeCloseTo(1.43)
    expect(room.children?.[0]?.total.cost).toBeCloseTo(1.03)
    expect(room.months[1]).toEqual({ kwh: 0, cost: 0, hours: 2, expected: 2 })
    expect(report.rooms.find((r) => r.name === 'Shed')?.total).toEqual({
      kwh: null,
      cost: null,
      hours: 0,
      expected: 3,
    })
    expect(JSON.stringify(report)).not.toContain('sensor.')
  })
  it('preserves fractional prices until the final sum', () => {
    const data = Array.from({ length: 500 }, () => ({ ...first, meters: [0.001, null, null] }))
    expect(costsOf(data, config, 'UTC', true).rooms[0]?.total.cost).toBeCloseTo(0.2)
  })
})

describe('Energy configuration', () => {
  it('accepts a split tariff and a declared room for each sensor', () => {
    expect(parseEnergy(JSON.stringify(config))).toEqual(config)
  })
  it.each([
    { meters: [config.meters[0], config.meters[0]] },
    { grid: config.meters[0]!.id },
    { rate: { ...config.rate, night: -1 } },
    { rate: { ...config.rate, second: { start: 10, end: 15 } } },
    { rate: { ...config.rate, weekdaysOnly: 'true' } },
    { meters: [{ id: 'sensor.foo', name: ' ', room: 'Test' }] },
    { solar: { profile: [[1]], source: 'Invalid', watts: 420, exportRate: 0 } },
    {
      solar: {
        profile: Array(12).fill(Array(24).fill(0.1)),
        source: 'Test',
        watts: 420,
        exportRate: 0,
        link: 'javascript:alert(1)',
      },
    },
  ])('refuses bad or overlapping inputs without echoing private data', (changes) => {
    expect(() => parseEnergy(JSON.stringify({ ...config, ...changes }))).toThrow(
      /^Invalid energy configuration\.$/,
    )
  })
})
