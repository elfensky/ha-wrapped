// @vitest-environment jsdom
import { expect, it } from 'vitest'
import type { EnergyConfig, Hour } from '../src/energy-types.ts'
import { solarReport, type SolarOptions } from '../src/solar.ts'
import { mountSolar } from '../web/solar.ts'

const config: EnergyConfig = {
  meters: [],
  grid: 'grid',
  rate: {
    day: 0.4,
    night: 0.21,
    start: 6,
    end: 11,
    second: { start: 17, end: 22 },
    weekdaysOnly: false,
  },
  solar: {
    profile: Array.from({ length: 12 }, () =>
      Array.from({ length: 24 }, (_, h) => (h === 12 ? 0.5 : 0)),
    ),
    source: 'Example roof',
    link: 'https://example.org/roof',
    watts: 400,
    exportRate: 0.1,
  },
}

const hours: Hour[] = [null, 0, 1].map((grid, i) => ({
  month: '2026-06',
  date: '2026-06-08',
  hour: 11 + i,
  dayRate: false,
  grid,
  meters: [],
}))
const root = document.body
const calculate = async (options: SolarOptions) => solarReport(hours, config, options)

it('distinguishes total savings from the extra battery saving and shows the evidence', async () => {
  mountSolar(root, calculate)
  expect(root.querySelector('[role=status]')?.textContent).toContain('Calculating')
  await Promise.resolve()
  expect(root.querySelector('h1')?.textContent).toContain('€0.19')
  expect(root.textContent).toContain('€0.09')
  expect(root.textContent).toContain('2 of 3 hours')
  expect(root.textContent).toContain('06:00–11:00 and 17:00–22:00 every day')
  expect(root.querySelector('a')?.href).toBe('https://example.org/roof')
  expect([...root.querySelectorAll('tbody tr')].map((row) => row.textContent)).toEqual([
    '1 panel€0.19€0.02',
    '2 panels€0.17€0.04',
    '5 panels€0.11€0.10',
    '10 panels€0.01€0.20',
    'Battery alone€1.26-€1.05',
    '5 panels + battery€0.02€0.19',
  ])
})

const field = (name: string) => root.querySelector<HTMLInputElement>(`input[name=${name}]`)!
const press = (label: string) =>
  [...root.querySelectorAll('button')].find((b) => b.textContent === label)!.click()

it('recalculates the illustration and costs for custom values and presets', async () => {
  mountSolar(root, calculate)
  await Promise.resolve()
  expect(field('panels')?.value).toBe('5')
  field('panels').value = '3'
  field('watts').value = '600'
  field('battery').value = '0.5'
  press('Calculate')
  await Promise.resolve()
  expect(root.querySelector('h1')?.textContent).toContain('€0.11')
  expect(root.textContent).toContain('3 panels at 600 W each with a 0.5 kWh battery')
  expect(root.querySelector('[role=img]')?.getAttribute('aria-label')).toContain('3 panels')
  field('battery').value = '0'
  press('10')
  await Promise.resolve()
  expect(root.textContent).toContain('10 panels at 600 W each')
  expect(root.querySelector('h1')?.textContent).toContain('€0.30')
  expect(root.querySelector('.solar-cover')?.textContent).toContain('€0.09 in net export credit')
  expect(root.textContent).not.toContain('Battery alone')
})

it('shows a gap without quoting a zero saving when grid history is absent', async () => {
  mountSolar(root, async () => solarReport([hours[0]!], config, {}))
  await Promise.resolve()
  expect(root.querySelector('h1')?.textContent).toContain('No grid readings')
  expect(root.textContent).toContain('0 of 1')
  expect(root.textContent).not.toContain('€0.00')
  expect(root.querySelector('table')).toBeNull()
})

it('retains the last estimate after an error and retries the failed size', async () => {
  let offline = false
  mountSolar(root, async (options) => {
    if (offline) throw new Error('No statistics available')
    return solarReport(hours, config, options)
  })
  await Promise.resolve()
  offline = true
  press('2')
  await Promise.resolve()
  expect(root.querySelector('[role=alert]')?.textContent).toContain('No statistics available')
  expect(root.querySelector('h1')?.textContent).toContain('€0.19')
  offline = false
  press('Retry')
  await Promise.resolve()
  expect(root.querySelector('h1')?.textContent).toContain('€0.08')
  expect(field('panels').value).toBe('2')
  expect(root.querySelector('[role=alert]')).toBeNull()
})

it('counts only energy delivered to the home as solar coverage', async () => {
  mountSolar(root, calculate)
  await Promise.resolve()
  expect(root.textContent).toContain('90% of home use')
  expect(root.textContent).toContain('From the battery0.9 kWh')
  expect(root.textContent).toContain('From the grid0.1 kWh')
  mountSolar(root, async () => solarReport([hours[1]!], config, {}))
  await Promise.resolve()
  expect(root.textContent).not.toMatch(/NaN|Infinity|% of home use/)
})
