import { describe, expect, it } from 'vitest'
import {
  bins,
  comparisonFor,
  shiftAnchor,
  windowFor,
  type Period,
  type Window,
} from '../src/time.ts'

const zone = 'Europe/Brussels'
const date = (ms: number) =>
  Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(zone).toPlainDate().toString()
const midnight = (day: string) =>
  Temporal.PlainDate.from(day).toZonedDateTime(zone).epochMilliseconds
const span = (w: Window | null) => w && [date(w.start), date(w.end)]
const window = (day: string, period: Period, today?: string) => windowFor(day, period, zone, today)

function hours(day: string) {
  const next = Temporal.PlainDate.from(day).add({ days: 1 }).toString()
  const bin = bins(window(next, 'month')).find((b) => date(b.start) === day)
  return bin && (bin.end - bin.start) / 3_600_000
}

it('Spring daylight saving days contain 23 hours', () => {
  expect(hours('2026-03-29')).toBe(23)
})

it('Autumn daylight saving days contain 25 hours', () => {
  expect(hours('2026-10-25')).toBe(25)
})

it('A decade starts on the zero year', () => {
  expect(bins(windowFor('2026-12-21', 'decade', zone))).toHaveLength(7)
})

describe('windowFor', () => {
  it('runs from local midnight to the local midnight that starts the day', () => {
    expect(window('2026-12-23', 'week')).toEqual({
      start: midnight('2026-12-21'),
      end: midnight('2026-12-23'),
      zone,
      period: 'week',
    })
  })

  it.each<[Period, string, string]>([
    ['week', '2026-12-27', '2026-12-21'],
    ['month', '2026-03-31', '2026-03-01'],
    ['quarter', '2026-03-31', '2026-01-01'],
    ['quarter', '2026-04-01', '2026-04-01'],
    ['year', '2026-12-31', '2026-01-01'],
    ['decade', '2029-12-31', '2020-01-01'],
    ['decade', '2030-01-01', '2030-01-01'],
  ])('starts the %s of %s on %s', (period, day, start) => {
    expect(date(window(day, period).start)).toBe(start)
  })

  it.each<[Period, string]>([
    ['week', '2026-12-21'],
    ['month', '2026-04-01'],
    ['quarter', '2026-04-01'],
    ['year', '2026-01-01'],
    ['decade', '2030-01-01'],
  ])('is empty for a %s on its first day', (period, day) => {
    const w = window(day, period)
    expect(w.end).toBe(w.start)
    expect(bins(w)).toEqual([])
  })

  it('completes a finished period when today is later', () => {
    expect(span(window('2026-02-10', 'month', '2026-12-22'))).toEqual(['2026-02-01', '2026-03-01'])
  })

  it('is empty for a period after today', () => {
    expect(span(window('2027-01-15', 'month', '2026-12-22'))).toEqual(['2027-01-01', '2027-01-01'])
  })
})

describe('bins', () => {
  it.each<[Period, number, Window['period']]>([
    ['week', 7, 'day'],
    ['month', 31, 'day'],
    ['quarter', 3, 'month'],
    ['year', 12, 'month'],
    ['decade', 10, 'year'],
  ])('tiles a whole %s with %i %s bins', (period, count, binPeriod) => {
    const w = window('2026-10-15', period, '2040-01-01')
    const parts = bins(w)
    expect(parts).toHaveLength(count)
    expect(parts.every((b) => b.period === binPeriod && b.zone === zone)).toBe(true)
    expect([w.start, ...parts.map((b) => b.end)]).toEqual([...parts.map((b) => b.start), w.end])
  })

  it('clips the last bin to the window end', () => {
    expect(span(bins(window('2026-05-10', 'quarter')).at(-1) ?? null)).toEqual([
      '2026-05-01',
      '2026-05-10',
    ])
  })

  it('returns a day window itself', () => {
    const [day] = bins(window('2026-12-23', 'week'))
    expect(day && bins(day)).toEqual([day])
  })
})

describe('shiftAnchor', () => {
  it.each<[string, Period, -1 | 1, string]>([
    ['2026-01-02', 'week', -1, '2025-12-26'],
    ['2026-01-31', 'month', 1, '2026-02-28'],
    ['2028-03-31', 'month', -1, '2028-02-29'],
    ['2026-05-31', 'quarter', -1, '2026-02-28'],
    ['2028-02-29', 'year', 1, '2029-02-28'],
    ['2028-02-29', 'decade', -1, '2018-02-28'],
  ])('moves %s by a %s (%i) to %s', (day, period, step, expected) => {
    expect(shiftAnchor(day, period, step)).toBe(expected)
  })
})

describe('comparisonFor', () => {
  it('takes the same number of days from the previous period', () => {
    const previous = comparisonFor(window('2026-12-10', 'month'))
    expect(span(previous)).toEqual(['2026-11-01', '2026-11-10'])
    expect(previous?.period).toBe('month')
  })

  it('counts local days, not hours, across a daylight saving change', () => {
    // the current week holds the 23 hour day
    const previous = comparisonFor(window('2026-03-25', 'week', '2026-03-30'))
    expect(span(previous)).toEqual(['2026-03-16', '2026-03-23'])
  })

  it('compares a single day bin with the day before', () => {
    const [monday] = bins(window('2026-12-23', 'week'))
    expect(monday && span(comparisonFor(monday))).toEqual(['2026-12-20', '2026-12-21'])
  })

  it('is null for an empty window', () => {
    expect(comparisonFor(window('2026-12-21', 'week'))).toBeNull()
  })

  it('is null when the previous period has too few days', () => {
    expect(comparisonFor(window('2026-03-15', 'month', '2026-12-22'))).toBeNull()
  })
})
