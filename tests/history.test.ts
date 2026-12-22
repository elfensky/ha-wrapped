import { describe, expect, it } from 'vitest'
import type { Item } from '../src/ha.ts'
import { normalise } from '../src/history.ts'
import { reduceDay } from '../src/measure.ts'
import type { Window } from '../src/time.ts'
import { failure, FakeHome, iso, item, ms, open, state, token, watching } from './fake-home.ts'

const HOUR = 3_600_000
const day: Window = {
  start: ms('00:00:00'),
  end: ms('00:00:00') + 24 * HOUR,
  zone: 'UTC',
  period: 'day',
}

describe('normalise', () => {
  it.each([
    ['presence:office#a', 'on', null, 'on'],
    ['motion', 'off', null, 'off'],
    ['flap', 'open', null, null],
    ['co2:office', '612.5', 'ppm', 612.5],
    ['co2:office', '612.5', 'mg/m³', null],
    ['co2:office', '', 'ppm', null],
    ['co2:office', 'Infinity', 'ppm', null],
    ['grid', '1234', 'Wh', 1.234],
    ['grid', '12.5', 'kWh', 12.5],
    ['grid', '2.3', 'MWh', 2300],
    ['grid', '5', 'm³', null],
    ['grid', '5', null, null],
    ['plug:washer', '40', 'W', 40],
    ['plug:washer', '1.2', 'kW', 1200],
    ['plug:washer', '3', 'A', null],
    ['cycle:washer', 'run', null, 'running'],
    ['cycle:washer', 'Running', null, 'running'],
    ['cycle:washer', 'in_use', null, 'running'],
    ['cycle:washer', 'pause', null, 'running'],
    ['cycle:washer', 'paused', null, 'running'],
    ['cycle:washer', 'finished', null, 'idle'],
  ])('%s reads %j %s as %j', (role, raw, unit, expected) => {
    expect(normalise(role, raw, unit)).toBe(expected)
  })

  it.each(['presence', 'motion', 'flap', 'co2', 'grid', 'plug', 'cycle', 'doorbell'])(
    '%s is unknown while unavailable',
    (role) => {
      expect(normalise(role, 'unavailable', 'kWh', 'on')).toBeNull()
      expect(normalise(role, 'unknown', 'kWh', 'on')).toBeNull()
    },
  )

  it('counts a doorbell press only on a real transition', () => {
    const press = (raw: string, previous?: string) => normalise('doorbell', raw, null, previous)
    expect(press('on', 'off')).toBe('press')
    expect(press('on')).toBe('available')
    expect(press('on', 'unavailable')).toBe('available')
    expect(press('off', 'on')).toBe('available')
    expect(press(iso('09:00:00'), iso('08:00:00'))).toBe('press')
    expect(press(iso('09:00:00'))).toBe('available')
    expect(press(iso('09:00:00'), iso('09:00:00'))).toBe('available')
    // Without a press ever, the event has no time yet.
    expect(press(iso('09:00:00'), 'unknown')).toBe('press')
    expect(press(iso('09:00:00'), 'unavailable')).toBe('available')
    expect(press('on', 'unknown')).toBe('available')
    expect(press('ringing', iso('08:00:00'))).toBeNull()
  })
})

describe('history', () => {
  const motion = item('binary_sensor.hall', 'motion:hall')
  const grid = item('sensor.grid', 'grid', 'Wh')

  const read = async (home: FakeHome, items: Item[], w = day) =>
    (await open(home)).history(items, w)

  it('asks for all changes of the selected entities, with the token in a header only', async () => {
    const home = new FakeHome()
    await read(home, [motion, item('binary_sensor.door', 'flap')])
    expect(home.requests).toHaveLength(1)
    const { url: address, authorization } = home.requests[0]!
    expect(address.pathname).toBe('/api/history/period/2026-12-14T00:00:00.000Z')
    expect(Object.fromEntries(address.searchParams)).toEqual({
      filter_entity_id: 'binary_sensor.hall,binary_sensor.door',
      end_time: '2026-12-15T00:00:00.000Z',
      no_attributes: '1',
    })
    expect(authorization).toBe(`Bearer ${token}`)
    expect(address.href).not.toContain(token)
    expect(home.sent.map((m) => m.type)).toEqual(['get_config'])
  })

  it('returns the initial state and each change in time order', async () => {
    const home = new FakeHome()
    const co2 = item('sensor.co2', 'co2', 'ppm')
    const ppm = { unit_of_measurement: 'ppm' }
    home.rest = () =>
      Response.json([
        [
          state(motion.id, 'off', '00:00:00'),
          state(motion.id, 'on', '02:00:00'),
          { state: 'off' },
          state(motion.id, 'off', '04:00:00'),
        ],
        [state(co2.id, '500', '00:00:00', ppm), state(co2.id, '700', '03:00:00', ppm)],
        [state('light.private', 'on', '01:00:00')],
        'malformed',
      ])
    const seen = await read(home, [motion, co2])
    expect(seen.map((e) => [e.role, e.value, e.at])).toEqual([
      ['motion:hall', 'off', ms('00:00:00')],
      ['co2', 500, ms('00:00:00')],
      ['motion:hall', 'on', ms('02:00:00')],
      ['co2', 700, ms('03:00:00')],
      ['motion:hall', 'off', ms('04:00:00')],
    ])
  })

  it('marks an unknown start with a null', async () => {
    const home = new FakeHome()
    home.rest = () => Response.json([[state(motion.id, 'on', '02:00:00')]])
    const seen = await read(home, [motion, { ...motion, id: 'binary_sensor.new' }])
    expect(seen.map((e) => [e.value, e.at])).toEqual([
      [null, ms('00:00:00')],
      [null, ms('00:00:00')],
      ['on', ms('02:00:00')],
    ])
    expect(new Set(seen.map((e) => e.id)).size).toBe(3)
  })

  it('gives one change the same id in history and live', async () => {
    const home = new FakeHome()
    home.states = [state(motion.id, 'off')]
    const { source, seen } = await watching(home, [motion])
    home.change(state(motion.id, 'on', '09:00:00.123456'))
    home.rest = () =>
      Response.json([
        [state(motion.id, 'off', '00:00:00'), state(motion.id, 'on', '09:00:00.123456')],
      ])
    const past = await source.history([motion], day)
    expect(past[1]).toEqual(seen[1])
  })

  it('counts doorbell presses, but not the initial state', async () => {
    const home = new FakeHome()
    const bell = item('event.front', 'doorbell')
    home.rest = () =>
      Response.json([
        [
          state(bell.id, '2026-12-13T18:00:00.000+00:00', '00:00:00'),
          state(bell.id, iso('10:00:00.000'), '10:00:00'),
        ],
      ])
    expect((await read(home, [bell])).map((e) => e.value)).toEqual(['available', 'press'])
  })

  it.each([
    ['unknown', ['press', 'press']],
    ['unavailable', ['available', 'press']],
  ])('after %s reads two presses as %j', async (first, expected) => {
    const home = new FakeHome()
    const bell = item('event.front', 'doorbell')
    home.rest = () =>
      Response.json([
        [
          state(bell.id, first, '00:00:00'),
          state(bell.id, iso('10:00:00.000'), '10:00:00'),
          state(bell.id, iso('11:00:00.000'), '11:00:00'),
        ],
      ])
    expect((await read(home, [bell])).map((e) => e.value)).toEqual([null, ...expected])
  })

  const plug = item('sensor.washer', 'plug:washer', 'kW')
  const inUnit = (value: string, time: string, unit?: string) =>
    state(plug.id, value, time, unit ? { unit_of_measurement: unit } : {})

  it('reads each old value with its own unit, not with the present one', async () => {
    const home = new FakeHome()
    const rows = [
      inUnit('40', '00:00:00', 'W'),
      inUnit('1.5', '02:00:00', 'kW'),
      inUnit('7', '03:00:00', 'A'),
      inUnit('8', '04:00:00'),
    ]
    home.rest = () => {
      const isShort = home.requests.at(-1)!.url.searchParams.has('no_attributes')
      return Response.json([isShort ? rows.map((row) => ({ ...row, attributes: {} })) : rows])
    }
    expect((await read(home, [plug])).map((e) => e.value)).toEqual([40, 1500, null, null])
  })

  it('asks for attributes only for the items that need a unit', async () => {
    const home = new FakeHome()
    await read(home, [motion, plug, item('sensor.co2', 'co2', 'ppm'), item('event.a', 'doorbell')])
    const asked = home.requests.map(({ url: { searchParams: query } }) => [
      query.get('filter_entity_id'),
      query.has('no_attributes'),
    ])
    expect(asked).toEqual([
      ['binary_sensor.hall,event.a', true],
      ['sensor.washer,sensor.co2', false],
    ])
  })

  const statistics = 'recorder/statistics_during_period'
  const hour = (index: number, sum: unknown) => ({
    start: day.start + (index - 1) * HOUR,
    end: day.start + index * HOUR,
    sum,
  })

  it('reads grid energy from hourly sums with a reading on both sides of the window', async () => {
    const home = new FakeHome()
    const rows = Array.from({ length: 31 }, (_, i) => hour(i - 3, 100 + i))
    home.replies[statistics] = () => ({ [grid.id]: rows, 'sensor.private': rows })
    const seen = await read(home, [grid])
    expect(home.requests).toEqual([])
    const request = home.sent.at(-1)!
    expect(request).toMatchObject({
      type: statistics,
      statistic_ids: [grid.id],
      period: 'hour',
      types: ['sum'],
      units: { energy: 'kWh' },
    })
    expect(Date.parse(request.start_time as string)).toBeLessThan(day.start - HOUR)
    expect(Date.parse(request.end_time as string)).toBeGreaterThan(day.end)
    expect(seen).toHaveLength(26)
    expect(seen[0]).toMatchObject({ role: 'grid', at: day.start, value: 103 })
    expect(seen.at(-1)).toMatchObject({ at: day.end + HOUR, value: 128 })
    const fact = reduceDay(day, seen).find((f) => f.metric === 'grid')
    expect(fact).toMatchObject({ numerator: 24, validSeconds: 86400, quality: 'observed' })
  })

  it('brackets a window that starts and ends between two hours', async () => {
    const home = new FakeHome()
    const rows = Array.from({ length: 31 }, (_, i) => hour(i - 3, i))
    home.replies[statistics] = () => ({ [grid.id]: rows })
    const half = { ...day, start: day.start + HOUR / 2, end: day.end - HOUR / 2 }
    const seen = await read(home, [grid], half)
    expect([seen[0]?.at, seen.at(-1)?.at]).toEqual([day.start, day.end])
  })

  it('keeps missing sums unknown and ignores malformed statistics', async () => {
    const home = new FakeHome()
    const rows = [hour(0, 5), hour(1, null), hour(2, 'x'), { sum: 4 }, 7, hour(3, 6)]
    home.replies[statistics] = () => ({ [grid.id]: rows })
    const values = async (unit: string) =>
      (await read(home, [{ ...grid, unit }])).map((e) => e.value)
    expect(await values('Wh')).toEqual([5, null, 6])
    expect(await values('m³')).toEqual([null, null, null])
    home.replies[statistics] = () => ({})
    expect(await read(home, [grid])).toMatchObject([{ at: day.start, value: null }])
  })

  it.each([
    ['an error status', () => new Response(`bad token ${token}`, { status: 401 }), /401/],
    ['a network error', () => Promise.reject(new Error(`no route with ${token}`)), /history/],
    ['a body that is not JSON', () => new Response(token), /history/],
    ['a body that is not a list', () => Response.json({ message: token }), /history/],
  ])('reports %s without the token', async (_, rest, message) => {
    const home = new FakeHome()
    home.rest = rest
    expect(await failure(read(home, [motion]))).toMatch(message)
  })

  it('reports refused or unusable statistics', async () => {
    const home = new FakeHome()
    expect(await failure(read(home, [grid]))).toMatch(/refused/)
    home.replies[statistics] = () => null
    expect(await failure(read(home, [grid]))).toMatch(/unexpected/)
  })

  it('refuses an item without a confirmed role', async () => {
    expect(await failure(read(new FakeHome(), [{ ...motion, role: undefined }]))).toMatch(/role/)
  })
})

describe('appliance runs from history', () => {
  /** Runs of one day in which the appliance enters each state an hour after the one before. */
  async function runs(states: string[], id = 'sensor.appliance') {
    const home = new FakeHome()
    const rows = states.map((value, i) => state(id, value, `${String(i).padStart(2, '0')}:00:00`))
    home.rest = () => Response.json([rows])
    const seen = await (await open(home)).history([item(id, 'cycle:appliance')], day)
    return reduceDay(day, seen).find((f) => f.metric === 'cycles:appliance')?.numerator
  }

  it.each([
    [
      'Miele switched on without a program',
      ['off', 'on', 'programmed', 'in_use', 'program_ended', 'on', 'off'],
      1,
    ],
    ['Home Connect waiting for the user', ['ready', 'run', 'actionrequired', 'run', 'finished'], 1],
    [
      'LG ThinQ phases',
      ['initial', 'running', 'rinsing', 'pause', 'rinsing', 'spinning', 'end'],
      1,
    ],
    ['Miele rinse hold', ['off', 'in_use', 'rinse_hold', 'in_use', 'program_ended'], 1],
    ['SmartThings', ['stop', 'run', 'pause', 'run', 'stop'], 1],
    ['Electrolux', ['ready_to_start', 'running', 'paused', 'running', 'end_of_cycle', 'off'], 1],
    ['an aborted run', ['ready', 'run', 'aborting', 'ready'], 0],
    ['a failed run', ['off', 'in_use', 'failure', 'off'], 0],
    ['an unrecognised state', ['ready', 'run', 'mystery', 'ready'], 0],
    ['a run after an aborted one', ['ready', 'run', 'aborting', 'ready', 'run', 'finished'], 1],
  ])('%s', async (_, states, expected) => {
    expect(await runs(states)).toBe(expected)
  })

  it('reads on as running only for a binary sensor', async () => {
    expect(await runs(['off', 'on', 'off', 'on', 'off'], 'binary_sensor.appliance')).toBe(2)
    expect(await runs(['off', 'on', 'off', 'on', 'off'])).toBe(0)
    expect(await runs(['off', 'on', 'finished', 'on', 'off'], 'binary_sensor.appliance')).toBe(0)
  })

  it.each(['aborting', 'error', 'cancel', 'program_interrupted', 'alarm', 'mystery'])(
    '%s is no evidence',
    (raw) => {
      expect(normalise('cycle', raw, null)).toBeNull()
    },
  )
})
