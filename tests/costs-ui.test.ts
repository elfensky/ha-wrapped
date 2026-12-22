// @vitest-environment jsdom
import { expect, it } from 'vitest'
import type { Costs, Series, Usage } from '../src/energy-types.ts'
import { mountCosts } from '../web/costs.ts'

const months = Array.from({ length: 12 }, (_, i) => `2025-${String(i + 1).padStart(2, '0')}`)
const reading = (
  cost: number | null,
  expected: number,
  hours = cost === null ? 0 : expected,
): Usage => ({ cost, kwh: cost === null ? null : cost * 4, hours, expected })
function device(name: string, room: string, cost: number): Series {
  const hours = [744, 672, 744, 720, 744, 720, 744, 744, 720, 744, 720, 744]
  return { name, room, months: hours.map((h) => reading(cost, h)), total: reading(cost * 12, 8760) }
}
function home(): Costs {
  const kitchen = device('Kitchen', 'Kitchen', 30)
  kitchen.children = [device('Oven', 'Kitchen', 13), device('Kettle', 'Kitchen', 17)]
  kitchen.total = reading(360, 17520)
  kitchen.months = kitchen.months.map((m) => reading(30, m.expected * 2))
  const study = { ...device('Study', 'Study', 20), children: [device('Computer', 'Study', 20)] }
  return {
    from: '2025-01-01',
    to: '2025-12-31',
    months,
    zone: 'UTC',
    demo: true,
    rate: {
      day: 0.25,
      night: 0.1725,
      start: 6,
      end: 11,
      second: { start: 17, end: 22 },
      weekdaysOnly: true,
    },
    grid: device('Grid', '', 80),
    rooms: [study, kitchen],
  }
}
const root = document.body

it('keeps grid imports separate and counts each device once at current rates', () => {
  mountCosts(root, home())
  expect(root.querySelector('h1')?.textContent).toContain('€600.00')
  expect(root.textContent).toContain('2,400 kWh')
  expect(root.textContent).toContain('Grid import')
  expect(root.querySelector('.cost-cover')!.textContent).toContain('€960.00')
  expect(root.querySelector('.cost-cover')!.textContent).toContain('62.5%')
  expect(root.textContent).toContain('€0.1725')
  expect(root.textContent).toContain('06:00–11:00 and 17:00–22:00 on weekdays')
  expect(root.textContent).toContain('1 Jan 2025')
  expect(root.textContent).toContain('31 Dec 2025')
  expect(root.textContent).toContain('Kitchen')
  expect(root.textContent).toContain('60%')
  expect(root.textContent).toContain('17,520 of 17,520 device-hours')
})

const press = (label: string) =>
  [...root.querySelectorAll('button')].find((b) => b.textContent?.includes(label))!.click()
const ranks = () => [...root.querySelectorAll('ol button')].map((b) => b.textContent)
const detail = () => root.querySelector('section[aria-labelledby]')!

it('ranks devices across rooms and follows a device back to its room', () => {
  mountCosts(root, home())
  expect(ranks()).toEqual([expect.stringContaining('Kitchen'), expect.stringContaining('Study')])
  expect(detail().textContent).toContain('Kettle')
  expect(detail().textContent).toContain('56.7%')
  press('Kettle')
  expect(ranks()).toEqual(
    ['Computer', 'Kettle', 'Oven'].map((name) => expect.stringContaining(name)),
  )
  expect(document.activeElement?.textContent).toBe('Kettle')
  expect(detail().textContent).toContain('€204.00')
  press('Back to ranking')
  expect(document.activeElement?.textContent).toContain('Kettle')
  press('Computer')
  press('View Study')
  expect(detail().querySelector('h2')?.textContent).toBe('Study')
  press('Devices')
  expect(detail().querySelector('h2')?.textContent).toBe('Computer')
  press('Rooms')
  expect(detail().querySelector('h2')?.textContent).toBe('Study')
})

it('distinguishes partial, absent and measured-zero months in the chart and its table', () => {
  const data = home()
  const study = data.rooms[0]!
  study.months[0] = reading(50, 744, 100)
  study.months[1] = reading(null, 672)
  study.months[2] = reading(0, 744)
  study.months[3] = reading(32, 720)
  study.total = reading(230, 8760, 7444)
  data.rooms = [study]
  mountCosts(root, data)
  expect(root.querySelector('h1')?.textContent).toContain('Partial')
  const months = [...detail().querySelectorAll<HTMLButtonElement>('[role=radio]')]
  expect(months).toHaveLength(12)
  expect(months[0]?.getAttribute('aria-label')).toMatch(/Jan 2025.*€50.00.*Partial.*100 of 744/)
  months[0]!.click()
  months[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
  expect(document.activeElement).toBe(months[1])
  expect(months[1]?.getAttribute('aria-checked')).toBe('true')
  expect(detail().querySelector('output')?.textContent).toMatch(/Feb 2025.*No data/)
  const rows = detail().querySelectorAll('tbody tr')
  expect(rows[1]?.textContent).toContain('No data')
  expect(rows[1]?.textContent).not.toContain('€0.00')
  expect(rows[2]?.textContent).toContain('€0.00')
  expect(detail().textContent).toContain('Highest complete month was Apr 2025 at €32.00')
  expect(detail().textContent).toContain('10 of 12 complete months')
  expect(detail().textContent).not.toMatch(/Highest month|per day/)
})

it('does not rank a lone month or present equal complete months as a peak', () => {
  const data = home()
  const room = data.rooms[1]!
  room.months = room.months.map((m, i) => (i === 0 ? m : reading(null, m.expected)))
  room.total = room.months[0]!
  data.rooms = [room]
  mountCosts(root, data)
  expect(detail().textContent).not.toContain('Highest')
  room.months[1] = reading(30, 1344)
  mountCosts(root, data)
  expect(detail().textContent).toContain('Every complete month came to €30.00')
})

it('compares a three-month peak with the other nine using calendar days, even for two devices', () => {
  const data = home()
  const kitchen = data.rooms[1]!
  kitchen.months[0] = reading(120, 1488)
  kitchen.months[1] = reading(60, 1344)
  kitchen.months[2] = reading(60, 1488)
  kitchen.total = reading(510, 17520)
  mountCosts(root, data)
  expect(detail().textContent).toContain('Highest month was Jan 2025 at €120.00')
  expect(detail().textContent).toContain('Jan–Mar 2025 averaged €2.67 per day')
  expect(detail().textContent).toContain('€0.98 per day')
  press('Study')
  expect(detail().textContent).not.toContain('Highest month was')
})

it('prices a change in measured use, with the same mix of rates and no projection over gaps', () => {
  const data = home()
  const study = data.rooms[0]!
  study.total = reading(120, 8760, 4380)
  mountCosts(root, data)
  press('Study')
  const slider = detail().querySelector('input')!
  expect(slider?.type).toBe('range')
  expect(detail().textContent).toContain('€12.00 less')
  slider.value = '20'
  slider.dispatchEvent(new Event('input'))
  expect(detail().textContent).toContain('€24.00 less')
  expect(detail().textContent).toContain('96 kWh')
  expect(detail().textContent).toContain('same mix of rates')
  expect(detail().textContent).toContain('measured hours only')
})

it('offers a next step when the home has only a grid meter or no retained device readings', () => {
  const data = home()
  mountCosts(root, { ...data, rooms: [] })
  expect(root.textContent).toContain('Add a device meter')
  expect(root.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')
  const missing = device('Lamp', 'Study', 0)
  missing.total = reading(null, 8760)
  missing.months = missing.months.map((m) => reading(null, m.expected))
  mountCosts(root, { ...data, rooms: [{ ...missing, name: 'Study', children: [missing] }] })
  expect(root.textContent).toContain('Check the meter history')
  expect(root.textContent).not.toContain('€0.00')
  expect(root.querySelector('input')).toBeNull()
})

it('shows the largest recorded total when every month has gaps, without estimating missing hours', () => {
  const data = home()
  const room = data.rooms[1]!
  const oven = room.children![0]!
  oven.months = oven.months.map((m, i) => reading(i === 3 ? 15 : 10, m.expected, m.expected - 1))
  oven.total = reading(125, 8760, 8748)
  room.months = room.months.map((m, i) => reading(i === 3 ? 32 : 27, m.expected, m.expected - 1))
  room.total = reading(329, 17520, 17508)
  mountCosts(root, data)
  expect(detail().textContent).toContain('Largest recorded total was Apr 2025 at €32.00')
  expect(detail().textContent).toContain('1,439 of 1,440 device-hours')
  expect(detail().textContent).toContain('Kettle accounted for €17.00')
  expect(detail().textContent).toContain('Missing readings can change the ranking')
  expect(detail().textContent).not.toContain('Highest complete month')
  oven.months[0] = reading(15, 744, 743)
  room.months[0] = reading(32, 1488, 1487)
  mountCosts(root, data)
  expect(detail().textContent).not.toContain('Largest recorded total was')
  oven.months[3] = reading(null, 720)
  room.children![1]!.months[3] = reading(40, 720)
  room.months[3] = reading(40, 1440, 720)
  mountCosts(root, data)
  expect(detail().textContent).toContain('Largest recorded total was Apr 2025 at €40.00')
  expect(detail().textContent).not.toContain('largest recorded share')
})

it('identifies the device behind a selected month only when the room has full readings for that month', () => {
  const data = home()
  const kitchen = data.rooms[1]!
  const kettle = kitchen.children![1]!
  kettle.months[0] = reading(15, 744, 600)
  kettle.total = reading(202, 8760, 8616)
  kitchen.months[0] = reading(28, 1488, 1344)
  kitchen.total = reading(358, 17520, 17376)
  mountCosts(root, data)
  expect(ranks()[1]).toContain('1 device')
  expect(ranks()[1]).not.toContain('1 devices')
  const output = detail().querySelector('output')!
  expect(output.textContent).toContain('Kettle accounted for €17.00')
  press('Jan')
  expect(output.textContent).toContain('Partial')
  expect(output.textContent).not.toContain('Kettle')
  expect(detail().textContent).not.toMatch(/Highest month|per day/)
})
