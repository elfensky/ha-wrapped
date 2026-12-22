import type { EnergyConfig, Hour } from './energy-types.ts'
import type { Source } from './ha.ts'
import { isRecord } from './history.ts'
import { midnight } from './time.ts'

const HOUR = 3_600_000

function* months(today: string, zone: string) {
  const limit = Temporal.PlainDate.from(today).with({ day: 1 })
  for (let back = 12; back > 0; back--) {
    const first = limit.subtract({ months: back })
    yield { start: midnight(first, zone), end: midnight(first.add({ months: 1 }), zone) }
  }
}

function changes(rows: unknown) {
  const values = new Map<number, number | null>()
  if (rows === undefined) return values
  if (!Array.isArray(rows)) throw new Error('Home Assistant sent an unexpected statistics series')
  for (const row of rows) {
    if (!isRecord(row)) continue
    const { start, end, sum } = row
    if (typeof start !== 'number') continue
    const valid =
      !values.has(start) &&
      (end === undefined || end === start + HOUR) &&
      typeof sum === 'number' &&
      Number.isFinite(sum)
    values.set(start, valid ? sum : null)
  }
  // A recorder change may span an outage. Only adjacent sums identify an hourly load.
  return new Map(
    Array.from(values, ([at, value]) => {
      const before = values.get(at - HOUR)
      return [
        at,
        before == null || value === null || value < before ? null : value - before,
      ] as const
    }),
  )
}

function monthHours(
  config: EnergyConfig,
  zone: string,
  start: number,
  end: number,
  reply: Record<string, unknown> = {},
): Hour[] {
  const { rate } = config
  const grid = changes(reply[config.grid])
  const meters = config.meters.map((meter) => changes(reply[meter.id]))
  const peaks = rate.second ? [rate, rate.second] : [rate]
  const hours: Hour[] = []
  // Recorder buckets start on UTC hours. Each belongs to the local month of its start.
  for (let at = Math.ceil(start / HOUR) * HOUR; at < end; at += HOUR) {
    const local = Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(zone)
    const date = local.toPlainDate().toString()
    hours.push({
      month: date.slice(0, 7),
      date,
      hour: local.hour,
      dayRate:
        (!rate.weekdaysOnly || local.dayOfWeek <= 5) &&
        peaks.some((peak) => local.hour >= peak.start && local.hour < peak.end),
      grid: grid.get(at) ?? null,
      meters: meters.map((meter) => meter.get(at) ?? null),
    })
  }
  return hours
}

/** The last twelve complete local months, with a gap for each missing reading. */
export function emptyHours(config: EnergyConfig, today: string, zone: string): Hour[] {
  const hours: Hour[] = []
  for (const { start, end } of months(today, zone))
    hours.push(...monthHours(config, zone, start, end))
  return hours
}

/** Read the selected meters and grid for the last twelve complete local months. */
export async function readHours(
  source: Source,
  config: EnergyConfig,
  today: string,
  check: () => void = () => {},
): Promise<Hour[]> {
  if (!source.energySums) throw new Error('Hourly energy statistics are unavailable')
  const { zone } = source.info
  const ids = [config.grid, ...config.meters.map((meter) => meter.id)]
  const hours: Hour[] = []
  for (const { start, end } of months(today, zone)) {
    check()
    const reply = await source.energySums(ids, start - HOUR, end)
    if (!isRecord(reply)) throw new Error('Home Assistant sent an unexpected statistics reply')
    hours.push(...monthHours(config, zone, start, end, reply))
  }
  return hours
}
