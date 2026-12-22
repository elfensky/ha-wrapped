import { expect, test } from 'vitest'
import { emptyHours, readHours } from '../src/energy-hours.ts'
import type { EnergyConfig } from '../src/energy-types.ts'
import { FakeHome, failure, open, token } from './fake-home.ts'

const command = 'recorder/statistics_during_period'

const config: EnergyConfig = {
  grid: 'sensor.grid',
  meters: [
    { id: 'sensor.lamp', room: 'Study', name: 'Lamp' },
    { id: 'sensor.fan', room: 'Loft', name: 'Fan' },
  ],
  rate: { day: 0.3, night: 0.2, start: 7, end: 22, weekdaysOnly: true },
}
const zone = 'Europe/Brussels'

test('the previous twelve full months include leap day and both clock changes', () => {
  const hours = emptyHours(config, '2024-12-19', zone)
  expect(hours).toHaveLength(8784)
  expect(hours[0]).toEqual({
    month: '2023-12',
    date: '2023-12-01',
    hour: 0,
    dayRate: false,
    grid: null,
    meters: [null, null],
  })
  expect(hours.at(-1)).toMatchObject({ date: '2024-11-30', hour: 23 })
  const clock = (date: string) => hours.filter((h) => h.date === date).map((h) => h.hour)
  expect(clock('2024-03-31').slice(0, 4)).toEqual([0, 1, 3, 4])
  expect(clock('2024-10-27').slice(0, 5)).toEqual([0, 1, 2, 2, 3])
})

test.each([true, false])(
  'day prices start at 7 and stop at 22, weekdaysOnly=%s',
  (weekdaysOnly) => {
    const rate = { ...config.rate, weekdaysOnly }
    const hours = emptyHours({ ...config, rate }, '2024-12-01', zone)
    const prices = (date: string) =>
      hours.filter((h) => h.date === date && [6, 7, 21, 22].includes(h.hour)).map((h) => h.dayRate)
    expect(prices('2023-12-01')).toEqual([false, true, true, false])
    expect(prices('2023-12-02')).toEqual([false, !weekdaysOnly, !weekdaysOnly, false])
    expect(prices('2023-12-03')).toEqual([false, !weekdaysOnly, !weekdaysOnly, false])
  },
)

test('both peak windows apply on Sunday when weekends are enabled', () => {
  const rate = {
    ...config.rate,
    start: 6,
    end: 11,
    second: { start: 17, end: 22 },
    weekdaysOnly: false,
  }
  const hours = emptyHours({ ...config, rate }, '2024-12-01', zone)
  const peaks = hours.filter((h) => h.date === '2024-03-31' && h.dayRate).map((h) => h.hour)
  expect(peaks).toEqual([6, 7, 8, 9, 10, 17, 18, 19, 20, 21])
})

test('recorder requests only the selected cumulative kWh readings for each complete local month', async () => {
  const home = new FakeHome()
  home.replies[command] = () => ({})
  const source = await open(home)
  const hours = await readHours(source, config, '2026-12-29')
  source.close()
  const requests = home.sent.slice(1)
  expect(requests).toHaveLength(12)
  for (const [i, request] of requests.entries()) {
    expect(request).toMatchObject({
      type: command,
      period: 'hour',
      types: ['sum'],
      units: { energy: 'kWh' },
      statistic_ids: ['sensor.grid', 'sensor.lamp', 'sensor.fan'],
    })
    if (i)
      expect(Date.parse(request.start_time as string)).toBe(
        Date.parse(requests[i - 1]!.end_time as string) - 3_600_000,
      )
  }
  expect(requests[0]!.start_time).toBe('2025-11-30T22:00:00.000Z')
  expect(requests[3]).toMatchObject({
    start_time: '2026-02-28T22:00:00.000Z',
    end_time: '2026-03-31T22:00:00.000Z',
  })
  expect(requests[11]!.end_time).toBe('2026-11-30T23:00:00.000Z')
  expect(hours).toHaveLength(8760)
  expect(hours.every((h) => h.grid === null && h.meters.every((v) => v === null))).toBe(true)
})

function reading(utc: string, sum: unknown) {
  const start = Date.parse(utc)
  return { start, end: start + 3_600_000, sum }
}

test('repeated local hours keep distinct readings and only their own month supplies each value', async () => {
  const home = new FakeHome()
  const prior = '2026-10-24T23:00Z'
  const early = '2026-10-25T00:00Z'
  const late = '2026-10-25T01:00Z'
  const boundary = '2026-10-31T23:00Z'
  home.replies[command] = ({ start_time }) => {
    if (start_time === '2026-09-30T21:00:00.000Z')
      return {
        'sensor.grid': [
          reading(late, 1.5),
          reading(early, 0),
          reading(prior, 0),
          reading(boundary, 300),
        ],
        'sensor.fan': [reading(prior, 0), reading(early, 0.1)],
        'sensor.lamp': [reading(early, 0), reading(late, 0.2)],
        'sensor.other': [reading(late, 90)],
      }
    if (start_time === '2026-10-31T22:00:00.000Z')
      return {
        'sensor.grid': [reading('2026-10-31T22:00Z', 2), reading(boundary, 4)],
      }
    return {}
  }
  const source = await open(home)
  const hours = await readHours(source, config, '2026-12-29')
  source.close()
  expect(hours.filter((h) => h.grid !== null)).toEqual([
    { month: '2026-10', date: '2026-10-25', hour: 2, dayRate: false, grid: 0, meters: [null, 0.1] },
    {
      month: '2026-10',
      date: '2026-10-25',
      hour: 2,
      dayRate: false,
      grid: 1.5,
      meters: [0.2, null],
    },
    {
      month: '2026-11',
      date: '2026-11-01',
      hour: 0,
      dayRate: false,
      grid: 2,
      meters: [null, null],
    },
  ])
})

test('recorder hours keep their UTC start even where local midnight falls between them', async () => {
  const home = new FakeHome()
  home.replies.get_config = () => ({ location_name: 'Fictional home', time_zone: 'Asia/Kolkata' })
  home.replies[command] = () => ({
    'sensor.grid': [reading('2025-11-30T18:00Z', 3), reading('2025-11-30T19:00Z', 4)],
  })
  const source = await open(home)
  const hours = await readHours(source, config, '2026-12-01')
  source.close()
  expect(hours[0]).toMatchObject({ date: '2025-12-01', hour: 0, grid: 1 })
})

test.each([[[token]], [{ 'sensor.grid': { reason: token } }]])(
  'invalid recorder replies fail without disclosing their contents',
  async (reply) => {
    const home = new FakeHome()
    home.replies[command] = () => reply
    const source = await open(home)
    const message = await failure(readHours(source, config, '2026-12-01'))
    source.close()
    expect(message).toMatch(/statistics/)
    expect(message).not.toContain(config.grid)
  },
)

test('never prices a multi-hour increase in the first hour after a gap', async () => {
  const home = new FakeHome()
  home.replies[command] = () => ({
    'sensor.grid': [
      reading('2025-11-30T22:00Z', 3),
      reading('2025-11-30T23:00Z', 4),
      reading('2025-12-01T01:00Z', 9),
      reading('2025-12-01T02:00Z', 11),
    ],
  })
  const source = await open(home)
  const hours = await readHours(source, config, '2026-12-01')
  source.close()
  expect(hours.slice(0, 4).map((h) => h.grid)).toEqual([1, null, null, 2])
})

test('invalid or duplicate readings leave gaps only in the affected series', async () => {
  const home = new FakeHome()
  const first = '2025-11-30T23:00Z'
  const second = '2025-12-01T00:00Z'
  const third = '2025-12-01T01:00Z'
  home.replies[command] = () => ({
    'sensor.grid': [
      null,
      reading('2025-11-30T22:00Z', 2),
      reading(first, 1),
      reading(second, null),
      reading(third, 2),
    ],
    'sensor.lamp': [
      reading('2025-11-30T22:00Z', 0),
      reading(first, 1),
      reading(first, 2),
      reading(second, '1'),
      reading(third, 0.3),
    ],
    'sensor.fan': [
      reading('2025-11-30T22:00Z', 0),
      reading(first, 0),
      { ...reading(second, 5), end: 0 },
      reading(third, null),
      reading(third, 0.2),
    ],
  })
  const source = await open(home)
  const hours = await readHours(source, config, '2026-12-01')
  source.close()
  expect(hours.slice(0, 3).map((h) => [h.grid, ...h.meters])).toEqual([
    [null, null, 0],
    [null, null, null],
    [null, null, null],
  ])
})
