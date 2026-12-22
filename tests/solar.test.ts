import { expect, it } from 'vitest'
import type { EnergyConfig, Hour } from '../src/energy-types.ts'
import { solarReport } from '../src/solar.ts'

const config = {
  meters: [],
  grid: 'grid',
  rate: { day: 0.4, night: 0.2, start: 7, end: 22, weekdaysOnly: true },
  solar: {
    profile: Array.from({ length: 12 }, (_, month) =>
      Array.from({ length: 24 }, (_, hour) => (month === 5 && hour === 12 ? 0.5 : 0)),
    ),
    source: 'Example roof',
    link: 'https://example.org/roof',
    watts: 400,
    exportRate: 0.1,
  },
} satisfies EnergyConfig

const hour = (hour: number, grid: number | null): Hour => ({
  month: '2026-06',
  date: '2026-06-08',
  hour,
  dayRate: hour >= 7 && hour < 22,
  grid,
  meters: [],
})

it('prices direct use and exports separately for each array, including a custom size', () => {
  const report = solarReport([hour(12, 0.5), hour(22, 1)], config, { panels: 3, watts: 500 })
  expect(report).toMatchObject({
    from: '2026-06-08',
    to: '2026-06-08',
    measured: 2,
    expected: 2,
    source: 'Example roof',
    link: 'https://example.org/roof',
    results: { cost: 0.4, load: 1.5 },
  })
  const rows = report.results!.panelsOnly
  expect(rows.map((row) => row.panels)).toEqual([1, 2, 3, 5, 10])
  expect(rows[0]!.saving).toBeCloseTo(0.1)
  expect(rows[2]).toMatchObject({ generated: 0.75, direct: 0.5, exported: 0.25, imported: 1 })
  expect(rows[2]!.cost).toBeCloseTo(0.175)
  expect(rows[2]!.saving).toBeCloseTo(0.225)
})

it('values only later discharge after losses and the lost export credit', () => {
  const report = solarReport([hour(11, 1), hour(12, 0), hour(22, 1)], config, {})
  expect(report.results!.panelsOnly.map((row) => row.panels)).toEqual([1, 2, 5, 10])
  const { both, batterySaving } = report.results!
  expect(both).toMatchObject({ generated: 1, direct: 0, charged: 1, discharged: 0.9, exported: 0 })
  expect(both.imported).toBeCloseTo(1.1)
  expect(both.cost).toBeCloseTo(0.42)
  expect(batterySaving).toBeCloseTo(0.08)
})

it('limits charging and discharge to half the usable capacity per hour', () => {
  const hours = [
    { ...hour(12, 0), date: '2026-06-06' },
    { ...hour(12, 0), date: '2026-06-07' },
    hour(12, 0),
    hour(13, 5),
  ]
  const { both } = solarReport(hours, config, { panels: 10, battery: 2 }).results!
  expect(both.charged).toBeCloseTo(2 / 0.9)
  expect(both.exported).toBeCloseTo(6 - 2 / 0.9)
  expect(both.discharged).toBe(1)
  expect(both.imported).toBe(4)
})

it('credits no battery use across unknown demand and does not invent exports for the gap', () => {
  const hours = [{ ...hour(12, 0), date: '2026-06-07' }, hour(12, null), hour(13, 1)]
  const { results, measured, expected } = solarReport(hours, config, {})
  expect([measured, expected]).toEqual([2, 3])
  expect(results!.both).toMatchObject({ generated: 1, imported: 1, exported: 0, discharged: 0 })
  expect(results!.batterySaving).toBeCloseTo(-0.1)
})

it('reports missing evidence as null, but a measured zero still permits exports', () => {
  expect(solarReport([], config, {}).results).toBeNull()
  expect(solarReport([hour(12, null)], config, {}).results).toBeNull()
  const { results } = solarReport([hour(12, 0)], config, { battery: 0 })
  expect(results!.both).toMatchObject({ exported: 1, cost: -0.1 })
  expect(results!.batterySaving).toBe(0)
})

it('buys energy off peak and discharges only at peak prices with no initial credit', () => {
  const hours = [hour(21, 1), hour(22, 0), hour(23, 1), { ...hour(7, 5), date: '2026-06-09' }]
  const { batteryOnly } = solarReport(hours, config, { battery: 2 }).results!
  expect(batteryOnly).toMatchObject({ charged: 2, discharged: 1, imported: 8, exported: 0 })
  expect(batteryOnly.cost).toBeCloseTo(2.6)
  expect(batteryOnly.saving).toBeCloseTo(0)
  const profitable = solarReport([hour(6, 0), hour(7, 1)], config, { battery: 2 }).results!
  expect(profitable.batteryOnly.saving).toBeCloseTo(0.16)
  expect(profitable.both.saving).toBe(0)
})

it.each([0.4, 0.38, 0.36])(
  'skips grid charging when the cheaper price %s does not cover losses',
  (night) => {
    const flat = { ...config, rate: { ...config.rate, night } }
    const { batteryOnly } = solarReport([hour(6, 0), hour(7, 1)], flat, {}).results!
    expect(batteryOnly).toMatchObject({ charged: 0, discharged: 0, imported: 1, saving: 0 })
  },
)

it('preserves both clock-change hours and caps grid charge at 5 kW even on a large battery', () => {
  const offPeak = { ...hour(2, 0), month: '2026-10', date: '2026-10-25' }
  const peak = { ...offPeak, hour: 12, dayRate: true, grid: 12 }
  const { results, measured } = solarReport([offPeak, offPeak, peak], config, { battery: 100 })
  expect(measured).toBe(3)
  expect(results!.both.generated).toBe(0)
  expect(results!.batteryOnly).toMatchObject({ charged: 10, discharged: 5, imported: 17 })
})
