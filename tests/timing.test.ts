import { it, expect } from 'vitest'
import { patternsOf } from '../src/patterns.ts'
import type { Hour, EnergyConfig } from '../src/energy-types.ts'
const c: EnergyConfig = {
  meters: [{ name: 'Desk', room: 'Studio', id: 'sensor.desk' }],
  grid: 'sensor.grid',
  rate: { day: 0.4, night: 0.24, start: 8, end: 16, weekdaysOnly: false },
}
const h: Hour = {
  date: '2026-03-01',
  month: '2026-03',
  dayRate: true,
  hour: 12,
  grid: 2,
  meters: [0],
}
it('separates high-price use, total cost and night draw, preserving missing and zero hours', () => {
  const rows = patternsOf(
    [
      h,
      { ...h, grid: 4, meters: [null] },
      { ...h, dayRate: false, hour: 1, grid: 1, meters: [null] },
    ],
    c,
  )
  expect(rows[0]?.slots[12]).toEqual({ kwh: 6, hours: 2, expected: 2 })
  expect(rows[0]?.expensive).toBe(6)
  expect(rows[1]?.slots[12]).toEqual({ kwh: 0, hours: 1, expected: 2 })
  expect(rows[1]?.slots[1]).toEqual({ kwh: null, hours: 0, expected: 1 })
  expect(rows[1]?.expensive).toBe(0)
})
it('can have no evidence at expensive hours, even when the cheap hours have readings', () => {
  const inverted = { ...c, rate: { ...c.rate, day: 0.12 } }
  expect(patternsOf([h], inverted)[0]?.expensive).toBeNull()
  expect(patternsOf([h], c)[0]?.slots[1]?.kwh).toBeNull()
})
