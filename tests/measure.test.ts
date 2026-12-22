import { describe, expect, it } from 'vitest'
import {
  air,
  reduceDay,
  stepCycle,
  unionSeconds,
  type CycleState,
  type Fact,
  type Observation,
  type ReduceOptions,
} from '../src/measure.ts'
import { summarize, type SummarizeOptions } from '../src/stories.ts'
import { midnight, windowFor, type Period, type Window } from '../src/time.ts'

const zone = 'Europe/Brussels'
const HOUR = 3600
const DAY = 24 * HOUR
const MINUTE = 60_000

/** Local wall time on a date, in epoch milliseconds. */
const at = (day: string, time = '00:00') =>
  Temporal.PlainDateTime.from(`${day}T${time}`).toZonedDateTime(zone).epochMilliseconds
const dayWindow = (day: string): Window => ({
  start: at(day),
  end: midnight(Temporal.PlainDate.from(day).add({ days: 1 }), zone),
  zone,
  period: 'day',
})

const today = '2026-12-14'
let nextId = 0
const obs = (role: string, time: string, value: Observation['value'], day = today) => ({
  at: at(day, time),
  role,
  value,
  id: `event-${nextId++}`,
})
const reduce = (events: Observation[], options?: ReduceOptions, day = today) =>
  new Map(reduceDay(dayWindow(day), events, options).map((f) => [f.metric, f]))

it('Overlap cannot inflate time', () => {
  expect(
    unionSeconds([
      [0, 1200],
      [900, 2100],
    ]),
  ).toBe(2100)
})

it('Short coverage must not change the denominator', () => {
  expect(air(1800, 2700, 3600)).toEqual({ below: 66.7, coverage: 75 })
})

it('Undefined percentages are null', () => {
  expect(air(0, 0, 3600)).toEqual({ below: null, coverage: 0 })
  expect(air(0, 0, 0)).toEqual({ below: null, coverage: null })
})

describe('room activity', () => {
  it('unites overlapping streams of one room', () => {
    const facts = reduce([
      obs('presence:office#desk', '00:00', 'off'),
      obs('presence:office#door', '00:00', 'off'),
      obs('presence:office#desk', '10:00', 'on'),
      obs('presence:office#door', '10:15', 'on'),
      obs('presence:office#desk', '10:20', 'off'),
      obs('presence:office#door', '10:35', 'off'),
    ])
    expect(facts.get('presence:office')).toEqual({
      metric: 'presence:office',
      date: today,
      mappingVersion: 1,
      numerator: 35 * 60,
      denominator: null,
      validSeconds: DAY,
      expectedSeconds: DAY,
      quality: 'observed',
    })
  })

  it('knows a room is occupied, but not clear, while one stream is unknown', () => {
    const fact = reduce([
      obs('presence:office#desk', '00:00', 'on'),
      obs('presence:office#door', '00:00', null),
      obs('presence:office#desk', '01:00', 'off'),
    ]).get('presence:office')
    expect(fact).toMatchObject({ numerator: HOUR, validSeconds: HOUR })
  })

  it('measures nothing before the first known value or after an unknown one', () => {
    const fact = reduce([
      obs('presence', '08:00', 'on'),
      obs('presence', '09:00', null),
      obs('presence', '10:00', 'unavailable'),
    ]).get('presence')
    expect(fact).toMatchObject({ numerator: HOUR, validSeconds: HOUR, expectedSeconds: DAY })
  })

  it('reports a day without a known value as missing', () => {
    expect(reduce([obs('presence', '00:00', null)]).get('presence')).toMatchObject({
      numerator: null,
      validSeconds: 0,
      quality: 'missing',
    })
  })

  it.each([
    ['2026-03-29', 23, 4],
    ['2026-10-25', 25, 6],
  ])('uses real seconds and a local 05:00 on %s', (day, hours, night) => {
    const facts = reduce(
      [obs('presence', '00:00', 'on', day), obs('motion', '00:00', 'off', day)],
      {},
      day,
    )
    expect(facts.get('presence')).toMatchObject({
      numerator: hours * HOUR,
      expectedSeconds: hours * HOUR,
    })
    expect(facts.get('motionNights')).toMatchObject({
      numerator: 0,
      validSeconds: night * HOUR,
      expectedSeconds: night * HOUR,
    })
  })

  it.each([
    ['04:59', 1],
    ['05:00', 0],
  ])('counts one active night for motion at %s as %i', (time, nights) => {
    const facts = reduce([
      obs('motion:hall', '00:00', 'off'),
      obs('motion:hall', time, 'on'),
      obs('motion:hall', time, 'off'),
      obs('motion:hall', '06:00', 'on'),
    ])
    expect(facts.get('motionNights:hall')?.numerator).toBe(nights)
    expect(facts.has('presence:hall')).toBe(false)
  })
})

describe('electricity', () => {
  const hourly = (values: (number | null)[]) =>
    values.map((value, hour) => ({
      at: at(today) + hour * HOUR * 1000,
      role: 'grid',
      value,
      id: `hour-${hour}`,
    }))
  const steady = Array.from({ length: 25 }, (_, hour) => 100 + hour)

  it('adds increments by interval end, including the reading at midnight', () => {
    const facts = reduce(hourly(steady))
    expect(facts.get('grid')).toMatchObject({ numerator: 24, validSeconds: DAY })
    expect(facts.get('gridNight')).toMatchObject({
      numerator: 5,
      denominator: 24,
      validSeconds: 5 * HOUR,
      expectedSeconds: 5 * HOUR,
    })
  })

  it('treats a lower reading as a new baseline and leaves the interval unmeasured', () => {
    const values = steady.map((v, hour) => (hour >= 10 ? v - 109 : v))
    expect(reduce(hourly(values)).get('grid')).toMatchObject({
      numerator: 23,
      validSeconds: DAY - HOUR,
    })
  })

  it('does not bridge an unknown reading', () => {
    const values = steady.map((v, hour) => (hour === 10 ? null : v))
    expect(reduce(hourly(values)).get('grid')).toMatchObject({
      numerator: 22,
      validSeconds: DAY - 2 * HOUR,
    })
  })

  it('attributes a short interval over midnight to the day of its end', () => {
    const events = [obs('grid', '23:30', 10, '2026-12-13'), obs('grid', '00:30', 11)]
    expect(reduce(events).get('grid')).toMatchObject({ numerator: 1, validSeconds: 1800 })
    expect(reduce(events, {}, '2026-12-13').get('grid')).toMatchObject({
      numerator: 0,
      validSeconds: 1800,
    })
  })

  it('excludes a long interval over midnight from both days', () => {
    const events = [obs('grid', '23:10', 10, '2026-12-13'), obs('grid', '00:30', 11)]
    const missing = { numerator: null, validSeconds: 0, quality: 'missing' }
    expect(reduce(events).get('grid')).toMatchObject(missing)
    expect(reduce(events, {}, '2026-12-13').get('grid')).toMatchObject(missing)
  })

  it('keeps a long interval over 05:00 in the total but not in the night share', () => {
    const facts = reduce([
      obs('grid', '00:00', 10),
      obs('grid', '04:00', 14),
      obs('grid', '05:30', 16),
      obs('grid', '06:00', 17),
    ])
    expect(facts.get('grid')).toMatchObject({ numerator: 7, validSeconds: 6 * HOUR })
    expect(facts.get('gridNight')).toMatchObject({
      numerator: 4,
      denominator: 5,
      validSeconds: 4 * HOUR,
    })
  })
})

describe('air', () => {
  it('counts time strictly below 1,000 ppm over valid time', () => {
    const facts = reduce([
      obs('co2:office', '10:00', 999),
      obs('co2:office', '10:30', 1000),
      obs('co2:office', '10:45', null),
    ])
    expect(facts.get('air:office')).toMatchObject({
      numerator: 1800,
      denominator: 2700,
      validSeconds: 2700,
      expectedSeconds: DAY,
    })
    expect(facts.has('airGap.occupied:office')).toBe(false)
  })

  it('weights the occupied and clear means by time in the same room only', () => {
    const facts = reduce([
      obs('presence:hall', '00:00', 'on'),
      obs('presence:office', '00:00', 'off'),
      obs('co2:office', '10:00', 500),
      obs('presence:office', '11:00', 'on'),
      obs('co2:office', '12:00', 900),
      obs('presence:office', '15:00', null),
    ])
    expect(facts.get('airGap.occupied:office')).toMatchObject({
      numerator: (500 + 3 * 900) * HOUR,
      denominator: 4 * HOUR,
      validSeconds: 5 * HOUR,
    })
    expect(facts.get('airGap.clear:office')).toMatchObject({
      numerator: 500 * HOUR,
      denominator: HOUR,
      validSeconds: 5 * HOUR,
    })
    expect(facts.has('airGap.occupied:hall')).toBe(false)
  })
})

describe('events', () => {
  it('counts a duplicate press once and excludes other days', () => {
    const press = obs('doorbell', '12:00', 'press')
    const facts = reduce([
      obs('doorbell', '23:00', 'press', '2026-12-13'),
      obs('doorbell', '00:00', 'available'),
      press,
      press,
      obs('doorbell', '12:01', 'press'),
      obs('doorbell', '00:00', 'press', '2026-12-15'),
    ])
    expect(facts.get('doorbell')).toMatchObject({ numerator: 2, validSeconds: DAY })
  })

  it('counts only known closed-to-open transitions, with a night subset', () => {
    const facts = reduce([
      obs('flap:litter', '00:00', 'on'),
      obs('flap:litter', '01:00', 'off'),
      obs('flap:litter', '02:00', 'on'),
      obs('flap:litter', '02:01', 'on'),
      obs('flap:litter', '03:00', null),
      obs('flap:litter', '04:00', 'on'),
      obs('flap:litter', '04:30', 'off'),
      obs('flap:litter', '05:00', 'on'),
    ])
    expect(facts.get('flap:litter')).toMatchObject({ numerator: 2, validSeconds: 23 * HOUR })
    expect(facts.get('flapNight:litter')).toMatchObject({
      numerator: 1,
      denominator: 2,
      validSeconds: 4 * HOUR,
    })
  })

  it('rejects a role it cannot measure', () => {
    expect(() => reduce([obs('lamp', '00:00', 'on')])).toThrow('lamp')
    expect(() => reduce([obs('grid#a', '00:00', 1), obs('grid#b', '00:00', 2)])).toThrow('grid')
  })
})

describe('cycles', () => {
  const profiles = { washer: { startWatts: 50, idleWatts: 5 } }
  const plug = (time: string, watts: number | null, day = today) =>
    obs('plug:washer', time, watts, day)

  it('counts a native run once, on the day it completes', () => {
    const events = [
      obs('cycle:washer', '20:00', 'idle', '2026-12-13'),
      obs('cycle:washer', '23:00', 'running', '2026-12-13'),
      obs('cycle:washer', '01:00', 'done'),
      obs('cycle:washer', '02:00', 'idle'),
    ]
    expect(reduce(events, {}, '2026-12-13').get('cycles:washer')?.numerator).toBe(0)
    expect(reduce(events).get('cycles:washer')).toMatchObject({
      numerator: 1,
      validSeconds: DAY,
      quality: 'observed',
    })
  })

  it('discards an interrupted native run and one whose start was not seen', () => {
    const facts = reduce([
      obs('cycle:washer', '00:00', 'running'),
      obs('cycle:washer', '01:00', 'idle'),
      obs('cycle:washer', '02:00', 'running'),
      obs('cycle:washer', '02:30', null),
      obs('cycle:washer', '02:31', 'running'),
      obs('cycle:washer', '03:00', 'idle'),
    ])
    expect(facts.get('cycles:washer')?.numerator).toBe(0)
  })

  it('counts a profiled run after five quiet minutes without another reading', () => {
    const facts = reduce(
      [plug('00:00', 1), plug('10:00', 200), plug('10:30', 2), plug('10:33', 60), plug('11:00', 1)],
      { profiles },
    )
    expect(facts.get('cycles:washer')).toMatchObject({ numerator: 1, quality: 'estimated' })
  })

  it('ignores a spike shorter than two minutes and an interrupted profiled run', () => {
    const facts = reduce(
      [
        plug('00:00', 1),
        plug('09:00', 200),
        plug('09:01', 1),
        plug('10:00', 200),
        plug('10:30', null),
        plug('10:31', 1),
        plug('10:32', 200),
        plug('11:00', 1),
      ],
      { profiles },
    )
    expect(facts.get('cycles:washer')?.numerator).toBe(0)
  })

  it('counts a profiled run that goes quiet before midnight on the next day', () => {
    const events = [
      plug('20:00', 1, '2026-12-13'),
      plug('22:00', 200, '2026-12-13'),
      plug('23:58', 1, '2026-12-13'),
    ]
    expect(reduce(events, { profiles }, '2026-12-13').get('cycles:washer')?.numerator).toBe(0)
    expect(reduce(events, { profiles }).get('cycles:washer')?.numerator).toBe(1)
  })

  it('prefers the native role and needs a profile for a plug', () => {
    const run = [plug('00:00', 1), plug('10:00', 200), plug('11:00', 1)]
    expect(reduce(run).size).toBe(0)
    const facts = reduce([obs('cycle:washer', '00:00', 'idle'), ...run], { profiles })
    expect([...facts.values()]).toMatchObject([{ metric: 'cycles:washer', numerator: 0 }])
  })

  it('resumes from a persisted state when only time advances', () => {
    const profile = profiles.washer
    let state: CycleState = { phase: 'idle', since: 0 }
    state = stepCycle(state, profile, 0, 200).state
    state = stepCycle(state, profile, 2 * MINUTE).state
    expect(state.phase).toBe('running')
    state = stepCycle(state, profile, 10 * MINUTE, 1).state
    state = JSON.parse(JSON.stringify(state)) as CycleState
    expect(stepCycle(state, profile, 15 * MINUTE - 1).completedAt).toBeNull()
    expect(stepCycle(state, profile, 16 * MINUTE)).toEqual({
      state: { phase: 'idle', since: 15 * MINUTE },
      completedAt: 15 * MINUTE,
    })
  })
})

describe('sub-windows of a day', () => {
  const profiles = { dryer: { startWatts: 50, idleWatts: 5 } }

  /** A repeatable fictional day with gaps, resets and sub-second times. */
  function scenario(seed: number): Observation[] {
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647
    const states = (...values: Observation['value'][]) =>
      values[Math.floor(random() * values.length)]!
    let meter = 500
    const reading = () => {
      if (random() < 0.05) return null
      meter = random() < 0.05 ? 0 : meter + Math.floor(random() * 4)
      return meter
    }
    const roles: [string, number, () => Observation['value']][] = [
      ['presence:office#desk', 40, () => states('on', 'off', 'off', null)],
      ['presence:office#door', 40, () => states('on', 'off', 'off')],
      ['motion:hall', 30, () => states('on', 'off', null)],
      ['co2:office', 60, () => states(600, 900, 1000, 1400, null)],
      ['grid', 60, reading],
      ['cycle:washer', 30, () => states('running', 'idle', 'idle', null)],
      ['plug:dryer', 90, () => states(0, 0, 1, 80, 200)],
      ['doorbell', 20, () => states('press', 'press', 'available', null)],
      ['flap:litter', 60, () => states('on', 'off', null)],
    ]
    const start = at(today) - 2 * HOUR * 1000
    const events = roles.flatMap(([role, count, value]) => [
      { at: start, role, value: null, id: `${role}-first` },
      ...Array.from({ length: count }, () => start + Math.floor(random() * 26 * HOUR * 1000))
        .sort((a, b) => a - b)
        .map((time, i) => ({ at: time, role, value: value(), id: `${role}-${i}` })),
    ])
    return events.sort((a, b) => a.at - b.at)
  }

  const add = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : a + b)
  function merge(a: Fact, b: Fact): Fact {
    const numerator = a.metric.startsWith('motionNights')
      ? a.numerator === null || b.numerator === null
        ? (a.numerator ?? b.numerator)
        : Math.max(a.numerator, b.numerator)
      : add(a.numerator, b.numerator)
    return {
      ...a,
      numerator,
      denominator: add(a.denominator, b.denominator),
      validSeconds: a.validSeconds + b.validSeconds,
      expectedSeconds: a.expectedSeconds + b.expectedSeconds,
      quality: a.quality === 'missing' ? b.quality : a.quality,
    }
  }

  it.each(Array.from({ length: 40 }, (_, i) => i + 1))('sum to the whole day, seed %i', (seed) => {
    const w = dayWindow(today)
    const events = scenario(seed * 7919)
    const cuts = [w.start, ...events.map((e) => e.at).filter((t, i) => t > w.start && i % 9 === 0)]
    cuts.push(at(today, '05:00'), w.start + 12_345_678, w.end)
    cuts.sort((a, b) => a - b)
    const merged = new Map<string, Fact>()
    for (const [i, start] of cuts.slice(0, -1).entries()) {
      const end = cuts[i + 1]!
      if (end === start) continue
      const part = events.filter((e) => e.at <= end)
      for (const fact of reduceDay({ ...w, start, end }, part, { profiles })) {
        const before = merged.get(fact.metric)
        merged.set(fact.metric, before ? merge(before, fact) : fact)
      }
    }
    const whole = reduceDay(w, events, { profiles })
    expect(whole).toHaveLength(12)
    expect([...merged.values()].sort((a, b) => a.metric.localeCompare(b.metric))).toEqual(
      whole.sort((a, b) => a.metric.localeCompare(b.metric)),
    )
  })

  it('need only the latest observation of a state as carried evidence', () => {
    const w = dayWindow(today)
    const noon = at(today, '12:00')
    const carried = [
      obs('presence', '11:00', 'on'),
      obs('flap', '11:00', 'off'),
      obs('grid', '11:30', 50),
    ]
    const later = [
      obs('flap', '12:00', 'on'),
      obs('grid', '12:30', 52),
      obs('presence', '13:00', 'off'),
    ]
    const facts = reduceDay({ ...w, start: noon }, [...carried, ...later])
    const byMetric = new Map(facts.map((f) => [f.metric, f]))
    expect(byMetric.get('presence')?.numerator).toBe(HOUR)
    expect(byMetric.get('flap')?.numerator).toBe(1)
    expect(byMetric.get('grid')).toMatchObject({ numerator: 2, validSeconds: HOUR })
  })
})

describe('summarize', () => {
  const fact = (metric: string, date: string, numerator: number | null, rest = {}): Fact => ({
    metric,
    date,
    mappingVersion: 1,
    numerator,
    denominator: null,
    validSeconds: numerator === null ? 0 : DAY,
    expectedSeconds: DAY,
    quality: numerator === null ? 'missing' : 'observed',
    ...rest,
  })
  const week = Array.from({ length: 7 }, (_, i) => `2026-12-${14 + i}`)
  const summary = (
    facts: Fact[],
    options?: SummarizeOptions,
    period: Period = 'week',
    day = '2026-12-14',
    until = '2026-12-21',
  ) =>
    new Map(
      summarize(facts, period, windowFor(day, period, zone, until), options).map((s) => [s.id, s]),
    )
  const values = (s: { bins: { value: number | null }[] } | undefined) =>
    s?.bins.map((b) => b.value)

  it('sums days and keeps an absent day missing in bins and coverage', () => {
    const facts = week.slice(1).map((d) => fact('presence:office', d, 1.25 * HOUR))
    const s = summary(facts, {
      sources: { 'presence:office': 'Desk sensor' },
      lastImport: '2026-12-21T03:15:00+01:00',
    }).get('presence:office')
    expect(s).toEqual({
      id: 'presence:office',
      title: 'Office presence',
      value: 7.5,
      unit: 'h',
      bins: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((label, i) => ({
        label,
        value: i ? 1.3 : null,
      })),
      coverage: 85.7,
      source: 'Desk sensor',
      quality: 'observed',
      lastImport: '2026-12-21T03:15:00+01:00',
      previous: null,
    })
  })

  it('titles stories from scope labels', () => {
    const facts = ['grid', 'cycles:washer', 'motionNights:back_hall'].map((m) =>
      fact(m, '2026-12-14', 1),
    )
    const titles = [...summary(facts, { labels: { washer: 'Laundry' } }).values()].map(
      (s) => s.title,
    )
    expect(titles).toEqual(['Back hall motion nights', 'Grid electricity', 'Laundry'])
  })

  it('leaves missing years of a decade blank and ignores facts outside the window', () => {
    const facts = [
      fact('grid', '2019-12-31', 99),
      fact('grid', '2024-05-01', 10),
      fact('grid', '2026-05-01', 5),
    ]
    const s = summary(facts, {}, 'decade').get('grid')
    expect(s?.value).toBe(15)
    expect(s?.bins.map((b) => [b.label, b.value])).toEqual([
      ['2020', null],
      ['2021', null],
      ['2022', null],
      ['2023', null],
      ['2024', 10],
      ['2025', null],
      ['2026', 5],
    ])
  })

  it('divides summed components rather than averaging percentages', () => {
    const facts = [
      fact('air:office', '2026-12-14', 1000, { denominator: 1000, validSeconds: 1000 }),
      fact('air:office', '2026-12-15', 0, { denominator: 3000, validSeconds: 3000 }),
    ]
    expect(summary(facts).get('air:office')).toMatchObject({ value: 25, unit: '%' })
  })

  it('needs both denominators for an air gap', () => {
    const gap = (date: string, occupied: [number, number], clear: [number, number]) => [
      fact('airGap.occupied:office', date, occupied[0], { denominator: occupied[1] }),
      fact('airGap.clear:office', date, clear[0], { denominator: clear[1] }),
    ]
    const facts = [
      ...gap('2026-12-14', [8000, 10], [15000, 30]),
      ...gap('2026-12-15', [30000, 30], [0, 0]),
    ]
    const s = summary(facts).get('airGap:office')
    expect(s).toMatchObject({ title: 'Office air gap', value: 450, unit: 'ppm', coverage: 28.6 })
    expect(values(s)?.slice(0, 2)).toEqual([300, null])
  })

  it('breaks a quiet streak on unknown, partial, estimated and pressed days', () => {
    const quiet = (rest: Fact[]) => summary(rest).get('quiet')
    const zeros = (...dates: number[]) => dates.map((d) => fact('doorbell', week[d]!, 0))
    expect(quiet(zeros(0, 1, 3, 4, 5))?.value).toBe(3)
    expect(quiet([...zeros(0, 1, 3), fact('doorbell', week[2]!, null)])?.value).toBe(2)
    expect(
      quiet([...zeros(0, 1, 3), fact('doorbell', week[2]!, 0, { validSeconds: DAY - 1 })])?.value,
    ).toBe(2)
    expect(
      quiet([...zeros(0, 1, 3), fact('doorbell', week[2]!, 0, { quality: 'estimated' })]),
    ).toMatchObject({ value: 2, quality: 'observed' })
    expect(quiet([...zeros(0, 1, 3), fact('doorbell', week[2]!, 1)])?.value).toBe(2)
    expect(quiet([fact('doorbell', week[2]!, 1)])?.value).toBe(0)
    expect(quiet([fact('doorbell', week[2]!, null)])).toMatchObject({
      value: null,
      quality: 'missing',
    })
  })

  it.each([
    ['grid', 'gridNight'],
    ['flap', 'flapNight'],
  ])('takes the overnight share of %s only from days with a complete night', (total, night) => {
    const share = (date: string, part: number | null, whole: number, nightSeconds: number) => [
      fact(total, date, whole),
      fact(night, date, part, {
        denominator: whole,
        validSeconds: nightSeconds,
        expectedSeconds: 5 * HOUR,
      }),
    ]
    const s = summary([
      ...share('2026-12-14', 2, 10, 5 * HOUR),
      ...share('2026-12-15', null, 90, 0),
      ...share('2026-12-16', 1, 90, 4 * HOUR),
    ]).get(night)
    expect(s).toMatchObject({ value: 20, unit: '%', coverage: 14.3 })
    expect(values(s)?.slice(0, 3)).toEqual([20, null, null])
  })

  it('reports estimates and absent evidence', () => {
    const estimated = fact('cycles:washer', '2026-12-15', 1, { quality: 'estimated' })
    expect(
      summary([fact('cycles:washer', '2026-12-14', 1), estimated]).get('cycles:washer')?.quality,
    ).toBe('estimated')
    expect(summary([fact('grid', '2026-12-14', null)]).get('grid')).toMatchObject({
      value: null,
      coverage: 0,
      quality: 'missing',
    })
  })

  it('keeps mapping versions separate', () => {
    const facts = [
      fact('grid', '2026-12-14', 5),
      fact('grid', '2026-12-15', 7, { mappingVersion: 2 }),
    ]
    const s = summary(facts, { previous: [] })
    expect([...s.keys()]).toEqual(['grid', 'grid@1'])
    expect(s.get('grid')?.value).toBe(7)
    expect(s.get('grid@1')).toMatchObject({
      value: 5,
      title: 'Grid electricity (earlier setup, version 1)',
    })
  })

  describe('previous', () => {
    const current = week.map((d) => fact('grid', d, 2))
    const before = Array.from({ length: 7 }, (_, i) =>
      fact('grid', `2026-12-${String(7 + i).padStart(2, '0')}`, 1),
    )
    const previous = (facts: Fact[], past?: Fact[]) =>
      summary(facts, { previous: past }).get('grid')?.previous

    it('compares two complete windows', () => {
      expect(previous(current, before)).toBe(7)
    })

    it('is null without facts or with an incomplete day in either window', () => {
      const partial = { ...before[0]!, validSeconds: DAY - 1 }
      expect(previous(current)).toBeNull()
      expect(previous(current, before.slice(1))).toBeNull()
      expect(previous(current, [partial, ...before.slice(1)])).toBeNull()
      expect(previous(current.slice(1), before)).toBeNull()
    })

    it('is null across mapping versions', () => {
      expect(
        previous(
          current.map((f) => ({ ...f, mappingVersion: 2 })),
          before,
        ),
      ).toBeNull()
    })
  })
})
