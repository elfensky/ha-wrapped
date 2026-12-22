import type { EnergyConfig } from './energy-types.ts'
import { isRecord } from './history.ts'

function requireValid(value: unknown): asserts value {
  if (!value) throw new Error('Invalid energy configuration.')
}

const named = (s: unknown): s is string => typeof s === 'string' && !!s.trim() && s.length <= 150
const sensor = (s: unknown): s is string => named(s) && /^sensor\.[a-z0-9_]+$/.test(s)
const bounded = (n: unknown, min: number, max: number): n is number =>
  typeof n === 'number' && n >= min && n <= max

function band(v: unknown) {
  requireValid(
    isRecord(v) &&
      bounded(v.start, 0, 23) &&
      bounded(v.end, 1, 24) &&
      Number.isInteger(v.start) &&
      Number.isInteger(v.end) &&
      v.end > v.start,
  )
  return { start: v.start, end: v.end }
}

function solarOf(v: unknown) {
  requireValid(
    isRecord(v) &&
      named(v.source) &&
      bounded(v.watts, 100, 1000) &&
      Number.isInteger(v.watts) &&
      bounded(v.exportRate, 0, 10) &&
      Array.isArray(v.profile) &&
      v.profile.length === 12,
  )
  const { link } = v
  if (link !== undefined) {
    const url = typeof link === 'string' && URL.parse(link)
    requireValid(
      typeof link === 'string' &&
        url &&
        url.protocol === 'https:' &&
        !url.username &&
        !url.password,
    )
  }
  const profile = v.profile.map((row: unknown) => {
    requireValid(Array.isArray(row) && row.length === 24)
    return row.map((kwh: unknown) => {
      requireValid(bounded(kwh, 0, 2))
      return kwh
    })
  })
  return { profile, link, source: v.source, watts: v.watts, exportRate: v.exportRate }
}

/** Only configured counters can enter the energy reports. The browser never supplies a sensor id. */
export function parseEnergy(text: string): EnergyConfig {
  let v: unknown
  try {
    v = JSON.parse(text)
  } catch {
    throw new Error('Invalid energy configuration.')
  }
  requireValid(isRecord(v) && sensor(v.grid) && Array.isArray(v.meters) && v.meters.length <= 64)
  const ids = new Set([v.grid])
  const meters = v.meters.map((m: unknown) => {
    requireValid(isRecord(m) && sensor(m.id) && named(m.name) && named(m.room) && !ids.has(m.id))
    ids.add(m.id)
    return { id: m.id, name: m.name.trim(), room: m.room.trim() }
  })
  const r = v.rate
  requireValid(
    isRecord(r) &&
      bounded(r.day, 0, 10) &&
      bounded(r.night, 0, 10) &&
      typeof r.weekdaysOnly === 'boolean',
  )
  const first = band(r)
  const second = r.second === undefined ? undefined : band(r.second)
  requireValid(!second || second.start >= first.end)
  const rate = { day: r.day, night: r.night, weekdaysOnly: r.weekdaysOnly, ...first, second }
  return { grid: v.grid, rate, meters, solar: v.solar === undefined ? undefined : solarOf(v.solar) }
}
