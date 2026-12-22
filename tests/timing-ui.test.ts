// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { mountTiming } from '../web/timing.ts'
import { demoEnergy } from '../src/energy-service.ts'

it('allows a homeowner to price just the share they could shift, with the grid separate', async () => {
  const data = await demoEnergy().costs()
  const root = document.createElement('main')
  mountTiming(root, data)
  const pick = root.querySelector('select')!
  expect(pick.options).toHaveLength(data.patterns.length)
  pick.value = '1'
  pick.dispatchEvent(new Event('change'))
  const input = root.querySelector('input')!
  input.value = '50'
  input.dispatchEvent(new Event('input'))
  const savings = data.patterns[1]!.expensive! * 0.5 * 0.12
  expect(root.querySelector('output')!.textContent).toContain(savings.toFixed(2))
  expect(root.querySelectorAll('tbody tr')).toHaveLength(24)
  expect(root.textContent).toContain('Workstation')
})

it('shows tied highs, selectable prices and no shift slider at zero use', async () => {
  const data = await demoEnergy().costs()
  const p = data.patterns[0]!
  for (const s of p.slots) s.kwh = s.hours * 0.04
  const root = document.createElement('main')
  mountTiming(root, data)
  expect(root.querySelector('h1')!.textContent).toContain('all 24 hours')
  const pick = root.querySelector<HTMLSelectElement>('#clock-hour')!
  pick.value = '7'
  pick.dispatchEvent(new Event('change'))
  expect(root.querySelector('.day-shape [role=status]')!.textContent).toMatch(/40 W.*0.36/)
  for (const s of p.slots) s.kwh = 0
  p.expensive = 0
  mountTiming(root, data)
  expect(root.querySelector('input')).toBeNull()
  expect(root.textContent).not.toContain('busiest')
  const s = p.slots[9]!
  s.hours--
  s.kwh = 0.0004 * s.hours
  p.expensive = s.kwh
  mountTiming(root, data)
  expect(root.querySelector('h1')!.textContent).toContain('Under 1 W')
  expect(root.querySelector('output')!.textContent).toContain('in measured hours')
  expect(root.textContent).not.toContain('over the 12 months')
})
it('never invents overnight use or savings when measurements are missing', async () => {
  const data = await demoEnergy().costs()
  const p = data.patterns[0]!
  p.expensive = null
  for (const s of p.slots) {
    s.kwh = null
    s.hours = 0
  }
  const root = document.createElement('main')
  mountTiming(root, data)
  expect(root.textContent).toContain('No grid readings')
  expect(root.querySelector('input')).toBeNull()
})
