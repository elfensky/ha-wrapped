import { nightEndOf, percent, round, type Fact, type Quality } from './measure.ts'
import { bins, comparisonFor, localDate, midnight, type Period, type Window } from './time.ts'

export type Summary = {
  id: string
  title: string
  value: number | null
  unit: string
  /** A bin is complete when the story fully covers each of its days. */
  bins: { label: string; value: number | null; complete: boolean }[]
  /** Percentage of the expected time that was measured and used. */
  coverage: number
  source: string
  quality: Quality
  lastImport: string
  previous: number | null
  /** Whether `previous` comes from estimated days, also in part. */
  previousEstimated: boolean
  /** Whether `value` is not rounded, so that a 0 or a 100% is a real one. */
  exact: boolean
}

export type SummarizeOptions = {
  /** Display names by scope. */
  labels?: Record<string, string>
  /** Source text by metric, such as `presence:office`. */
  sources?: Record<string, string>
  lastImport?: string
  /** The present mapping version by metric. By default, the newest one of the window. */
  versions?: Record<string, number | undefined>
  /** Facts of the window that `comparisonFor` returns. */
  previous?: Fact[]
}

type Day = { date: string; start: number; end: number }

/** The facts of one local day, or null when the story cannot use that day. */
type Slot = { main: Fact; other?: Fact; complete: boolean } | null

type Story = {
  id: string
  /** Title without a scope. */
  title: string
  /** Follows the scope label in a title. */
  suffix: string
  unit: string
  /** The main fact, when it is not the story id. */
  fact?: string
  /** A second fact that every used day needs. */
  other?: string
  /** The main fact spans only midnight to 05:00. */
  night?: true
  /** Uses only days on which every fact is complete. */
  wholeDays?: true
  /** Uses only observed days, never estimates. */
  observed?: true
  /** Not rounded. */
  value: (days: Slot[]) => number | null
}

const used = (days: Slot[]) => days.filter((d) => d !== null)

function components(facts: Fact[]) {
  let [numerator, denominator] = [0, 0]
  for (const f of facts) {
    numerator += f.numerator ?? 0
    denominator += f.denominator ?? 0
  }
  return { numerator, denominator }
}

const sum =
  (divisor = 1) =>
  (days: Slot[]) => {
    const facts = used(days).map((d) => d.main)
    return facts.length ? components(facts).numerator / divisor : null
  }

function share(days: Slot[]) {
  const { numerator, denominator } = components(used(days).map((d) => d.main))
  return denominator > 0 ? (numerator / denominator) * 100 : null
}

function gap(days: Slot[]) {
  const occupied = components(used(days).map((d) => d.main))
  const clear = components(used(days).flatMap((d) => d.other ?? []))
  if (!occupied.denominator || !clear.denominator) return null
  return occupied.numerator / occupied.denominator - clear.numerator / clear.denominator
}

/** The longest run of zeros. A null breaks it, because missing evidence is not silence. */
export function streak(counts: (number | null)[]): number {
  let [longest, current] = [0, 0]
  for (const count of counts) {
    current = count === 0 ? current + 1 : 0
    longest = Math.max(longest, current)
  }
  return longest
}

const quiet = (days: Slot[]) =>
  used(days).length ? streak(days.map((day) => day?.main.numerator ?? null)) : null

const stories: Story[] = [
  { id: 'presence', title: 'Presence', suffix: ' presence', unit: 'h', value: sum(3600) },
  {
    id: 'motionNights',
    title: 'Motion nights',
    suffix: ' motion nights',
    unit: 'nights',
    night: true,
    value: sum(),
  },
  {
    id: 'grid',
    title: 'Grid electricity',
    suffix: ' grid electricity',
    unit: 'kWh',
    value: sum(),
  },
  {
    id: 'gridNight',
    title: 'Overnight grid share',
    suffix: ' overnight grid share',
    unit: '%',
    other: 'grid',
    night: true,
    wholeDays: true,
    value: share,
  },
  { id: 'air', title: 'Air', suffix: ' air', unit: '%', value: share },
  {
    id: 'airGap',
    title: 'Air gap',
    suffix: ' air gap',
    unit: 'ppm',
    fact: 'airGap.occupied',
    other: 'airGap.clear',
    value: gap,
  },
  { id: 'cycles', title: 'Appliance runs', suffix: '', unit: 'runs', value: sum() },
  { id: 'doorbell', title: 'Doorbell', suffix: '', unit: 'presses', value: sum() },
  {
    id: 'quiet',
    title: 'Quiet doorbell days',
    suffix: ' quiet days',
    unit: 'days',
    fact: 'doorbell',
    wholeDays: true,
    observed: true,
    value: quiet,
  },
  { id: 'flap', title: 'Pet flap', suffix: '', unit: 'openings', value: sum() },
  {
    id: 'flapNight',
    title: 'Overnight flap share',
    suffix: ' overnight share',
    unit: '%',
    other: 'flap',
    night: true,
    wholeDays: true,
    value: share,
  },
]

/** Metric, then mapping version, then date. */
type Index = Map<string, Map<number, Map<string, Fact>>>

function index(facts: Fact[], days: Day[]): Index {
  const dates = new Set(days.map((d) => d.date))
  const result: Index = new Map()
  for (const f of facts) {
    if (!dates.has(f.date)) continue
    const versions = result.get(f.metric) ?? new Map<number, Map<string, Fact>>()
    result.set(f.metric, versions)
    const byDate = versions.get(f.mappingVersion) ?? new Map<string, Fact>()
    versions.set(f.mappingVersion, byDate)
    byDate.set(f.date, f)
  }
  return result
}

/** The window's local days. A month always has daily bins. */
const daysOf = (w: Window): Day[] =>
  bins({ ...w, period: 'month' }).map(({ start, end }) => ({
    date: localDate(start, w.zone).toString(),
    start,
    end,
  }))

function binLabel(start: number, period: Period, zone: string): string {
  const date = localDate(start, zone)
  switch (period) {
    case 'week':
      return date.toLocaleString('en', { weekday: 'short' })
    case 'month':
      return String(date.day)
    case 'quarter':
    case 'year':
      return date.toLocaleString('en', { month: 'short' })
    case 'decade':
      return String(date.year)
  }
}

/** Reads one story, scope and mapping version over a list of days. */
function evidence(
  story: Story,
  scope: string,
  version: number,
  days: Day[],
  facts: Index,
  zone: string,
) {
  const series = (id: string) => facts.get(id + scope)?.get(version)
  const mains = series(story.fact ?? story.id)
  const others = story.other ? series(story.other) : undefined
  let [valid, expected] = [0, 0]
  const slots = days.map(({ date, start, end }): Slot => {
    const main = mains?.get(date)
    const other = others?.get(date)
    const daySpan = (end - start) / 1000
    const mainSpan = story.night ? midnightToNightEnd(date, zone) : daySpan
    const mainExpected = expectedOf(main, mainSpan)
    const otherExpected = expectedOf(other, daySpan)
    // A night share divides by the whole day, so the whole day is its evidence.
    const byDay = story.night && story.other
    expected += byDay ? otherExpected : mainExpected
    if (!main || main.numerator === null || (story.other && !other)) return null
    const complete =
      main.validSeconds >= mainExpected && (!other || other.validSeconds >= otherExpected)
    if (story.wholeDays && !complete) return null
    if (story.observed && main.quality !== 'observed') return null
    valid += (byDay && other ? other : main).validSeconds
    return { main, other, complete }
  })
  return {
    slots,
    whole: slots.every((slot) => slot?.complete),
    coverage: percent(valid, expected) ?? 0,
  }
}

/** A fact of a part of the day still leaves the rest of its span unmeasured. */
const expectedOf = (fact: Fact | undefined, span: number) =>
  Math.max(fact?.expectedSeconds ?? 0, span)

const midnightToNightEnd = (date: string, zone: string) =>
  (nightEndOf(date, zone) - midnight(Temporal.PlainDate.from(date), zone)) / 1000

const rounded = (value: number | null) => (value === null ? null : round(value))

function qualityOf(slots: Slot[]): Quality {
  const facts = used(slots).flatMap((d) => [d.main, d.other ?? d.main])
  if (!facts.length) return 'missing'
  return facts.some((f) => f.quality === 'estimated') ? 'estimated' : 'observed'
}

function titleOf(story: Story, scope: string, labels: Record<string, string>): string {
  const slug = scope.slice(1)
  if (!slug) return story.title
  const words = slug.replaceAll('_', ' ')
  return (labels[slug] ?? words.charAt(0).toUpperCase() + words.slice(1)) + story.suffix
}

/** Story summaries of the facts whose dates lie in `w`. Mapping versions stay separate. */
export function summarize(
  facts: Fact[],
  period: Period,
  w: Window,
  options: SummarizeOptions = {},
): Summary[] {
  const window: Window = { ...w, period }
  const days = daysOf(window)
  const current = index(facts, days)
  const past = options.previous ? comparisonFor(window) : null
  const pastDays = past ? daysOf(past) : []
  const pastFacts = index(options.previous ?? [], pastDays)
  const groups = bins(window).map((bin) => ({
    label: binLabel(bin.start, period, w.zone),
    includes: (day: Day | undefined) => !!day && day.start >= bin.start && day.start < bin.end,
  }))

  return stories.flatMap((story) =>
    [...current].flatMap(([factMetric, versions]) => {
      const [factId = ''] = factMetric.split(':')
      if (factId !== (story.fact ?? story.id)) return []
      const scope = factMetric.slice(factId.length)
      const metric = story.id + scope
      const title = titleOf(story, scope, options.labels ?? {})
      const newestFirst = [...versions.keys()].sort((a, b) => b - a)
      const present = options.versions?.[metric] ?? newestFirst[0]
      return newestFirst.map((version): Summary => {
        const { slots, whole, coverage } = evidence(story, scope, version, days, current, w.zone)
        const before = evidence(story, scope, version, pastDays, pastFacts, w.zone)
        const raw = story.value(slots)
        const value = rounded(raw)
        const previous = past && whole && before.whole ? rounded(story.value(before.slots)) : null
        const isEarlier = version !== present
        return {
          id: isEarlier ? `${metric}@${version}` : metric,
          title: isEarlier ? `${title} (earlier setup, version ${version})` : title,
          value,
          unit: story.unit,
          bins: groups.map(({ label, includes }) => {
            const inBin = slots.filter((_, day) => includes(days[day]))
            return {
              label,
              value: rounded(story.value(inBin)),
              complete: inBin.every((slot) => slot?.complete),
            }
          }),
          coverage,
          source: options.sources?.[metric] ?? '',
          quality: qualityOf(slots),
          lastImport: options.lastImport ?? '',
          previous,
          previousEstimated: previous !== null && qualityOf(before.slots) === 'estimated',
          exact: value === raw,
        }
      })
    }),
  )
}
