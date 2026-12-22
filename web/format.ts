import type { Recap } from './api.ts'

const day = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
})
// A date has no zone. UTC on both sides keeps the browser from moving it.
const utc = (date: string) => new Date(`${date}T00:00:00Z`)

export type Range = Pick<Recap, 'period' | 'from'> & { to: string }

export const dateText = (date: string) => day.format(utc(date))
/** Such as '14–20 Dec 2026'. Browsers differ in the spaces between two days of one month. */
export const rangeText = ({ from, to }: Range) =>
  day.formatRange(utc(from), utc(to)).replace(/^(\d+)\s*–\s*(?=\d)/, '$1–')
export const dayCount = ({ from, to }: Range) => (+utc(to) - +utc(from)) / 86_400_000 + 1

/** A moment in the zone of the home. */
export function momentText(iso: string | null, zone: string): string {
  if (!iso) return 'None yet'
  try {
    const style = { dateStyle: 'medium', timeStyle: 'short', timeZone: zone } as const
    return new Intl.DateTimeFormat('en-GB', style).format(new Date(iso))
  } catch {
    // An old browser can lack a new zone name. The time in UTC is still right.
    return iso
  }
}

export const round = (value: number) => Math.round(value * 10) / 10

export const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

const numberText = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: 1 })

const units: Record<string, [one: string, more: string]> = {
  h: ['hour', 'hours'],
  nights: ['night', 'nights'],
  runs: ['run', 'runs'],
  presses: ['press', 'presses'],
  days: ['day', 'days'],
  openings: ['opening', 'openings'],
  points: ['percentage point', 'percentage points'],
}

/** A value with its unit, such as '1 press' or '71%'. */
export function amount(value: number, unit: string): string {
  if (unit === '%') return `${numberText(value)}%`
  const [one, more] = units[unit] ?? [unit, unit]
  return `${numberText(value)} ${value === 1 ? one : more}`
}

const parts = {
  week: 'day',
  month: 'day',
  quarter: 'month',
  year: 'month',
  decade: 'year',
} as const
/** What one bin of the period spans. */
export const binSpan = ({ period }: Pick<Range, 'period'>) => parts[period]

const spanLength = { day: 10, month: 7, year: 4 }
/** Whether the last bin still runs. A day never does, because the last one is complete. */
function isCurrent(range: Range, today: string): boolean {
  const length = spanLength[binSpan(range)]
  return range.to.slice(0, length) === today.slice(0, length)
}

/** The name of a bin outside of a narrow axis: '14 Dec' for the 14th day of a month. */
const binName = ({ period, from }: Range, label: string) =>
  period === 'month' ? `${label} ${dateText(from).split(' ')[1]}` : label

/** The names of the bins. The last one can hold the days of a month or a year that still runs. */
export const binNames = (bins: { label: string }[], range: Range, today: string) =>
  bins.map(({ label }, i) => {
    const runs = i === bins.length - 1 && isCurrent(range, today)
    return `${binName(range, label)}${runs ? ' so far' : ''}`
  })
