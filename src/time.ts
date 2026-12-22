export type Period = 'week' | 'month' | 'quarter' | 'year' | 'decade'

/** Epoch milliseconds, end exclusive. */
export type Window = { start: number; end: number; zone: string; period: Period | 'day' }

const length = {
  day: { days: 1 },
  week: { days: 7 },
  month: { months: 1 },
  quarter: { months: 3 },
  year: { years: 1 },
  decade: { years: 10 },
}

const binPeriod = {
  week: 'day',
  month: 'day',
  quarter: 'month',
  year: 'month',
  decade: 'year',
} as const

export const midnight = (date: Temporal.PlainDate, zone: string) =>
  date.toZonedDateTime(zone).epochMilliseconds

export const localDate = (ms: number, zone: string) =>
  Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(zone).toPlainDate()

function firstDay(date: Temporal.PlainDate, period: Period): Temporal.PlainDate {
  switch (period) {
    case 'week':
      return date.subtract({ days: date.dayOfWeek - 1 })
    case 'month':
      return date.with({ day: 1 })
    case 'quarter':
      return date.with({ month: date.month - ((date.month - 1) % 3), day: 1 })
    case 'year':
      return date.with({ month: 1, day: 1 })
    case 'decade':
      return date.with({ year: date.year - (date.year % 10), month: 1, day: 1 })
  }
}

/** The period that contains `day`, up to the local midnight that starts `today`. */
export function windowFor(day: string, period: Period, zone: string, today = day): Window {
  const first = firstDay(Temporal.PlainDate.from(day), period)
  const start = midnight(first, zone)
  const full = midnight(first.add(length[period]), zone)
  const limit = midnight(Temporal.PlainDate.from(today), zone)
  return { start, end: Math.max(start, Math.min(full, limit)), zone, period }
}

export function bins(w: Window): Window[] {
  if (w.period === 'day') return [w]
  const period = binPeriod[w.period]
  const result: Window[] = []
  let date = localDate(w.start, w.zone)
  for (let start = w.start; start < w.end;) {
    date = date.add(length[period])
    const next = midnight(date, w.zone)
    result.push({ start, end: Math.min(next, w.end), zone: w.zone, period })
    start = next
  }
  return result
}

/** A date in the adjacent period, for previous and next navigation. */
export function shiftAnchor(day: string, period: Period, step: -1 | 1): string {
  const date = Temporal.PlainDate.from(day)
  return (step === 1 ? date.add(length[period]) : date.subtract(length[period])).toString()
}

/** The same number of local days at the start of the previous period. */
export function comparisonFor(w: Window): Window | null {
  const first = localDate(w.start, w.zone)
  const days = first.until(localDate(w.end, w.zone)).days
  const previous = first.subtract(length[w.period])
  if (days === 0 || days > previous.until(first).days) return null
  return {
    start: midnight(previous, w.zone),
    end: midnight(previous.add({ days }), w.zone),
    zone: w.zone,
    period: w.period,
  }
}
