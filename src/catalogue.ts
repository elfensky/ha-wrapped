import type { Item, Kind } from './ha.ts'
import { isEnergyUnit, isPowerUnit } from './history.ts'
import type { Profile } from './measure.ts'

export type Match = {
  /** A story id with its scope, or the bare story id while no scope is known. */
  id: string
  status: 'ready' | 'confirm' | 'missing'
  /** The devices that the story reads or asks about. */
  aliases: string[]
  /** One sentence without an entity id, a room or a label. */
  reason: string
  /** An AI Task chose this story and wrote the reason. */
  suggested?: true
}

type Need = {
  roles: string[]
  facts: string[]
  /** One role is not enough. */
  together?: true
  /** What the story shows, and what it cannot prove. A fixed text for the owner and the AI Task. */
  shows: string
  missing: string
}

const GRID = 'Needs an energy meter in kWh for the grid import, with long-term statistics.'
const BELL = 'Needs a doorbell that reports each press.'
const FLAP = 'Needs a contact sensor on a pet flap.'

export const needs: Record<string, Need> = {
  presence: {
    roles: ['presence'],
    facts: ['presence'],
    shows:
      'Hours in which a sensor reported presence in a room. Pets can trigger it, and it does not tell who was there.',
    missing: 'Needs a presence or occupancy sensor.',
  },
  motionNights: {
    roles: ['motion'],
    facts: ['motionNights'],
    shows:
      'Number of nights with motion between 00:00 and 05:00. The sensor does not tell how long the motion lasted or who moved, and pets can trigger it.',
    missing: 'Needs a motion sensor.',
  },
  grid: {
    roles: ['grid'],
    facts: ['grid'],
    shows: 'Electricity import from the grid in kWh. It does not tell which appliance used it.',
    missing: GRID,
  },
  gridNight: {
    roles: ['grid'],
    facts: ['gridNight', 'grid'],
    shows: 'Share of the grid import between 00:00 and 05:00. A high share does not prove waste.',
    missing: GRID,
  },
  air: {
    roles: ['co2'],
    facts: ['air'],
    shows:
      'Share of the measured time with CO₂ below 1,000 ppm. It does not measure any other pollutant.',
    missing: 'Needs a CO₂ sensor in ppm.',
  },
  airGap: {
    roles: ['co2', 'presence'],
    facts: ['airGap.occupied', 'airGap.clear'],
    together: true,
    shows:
      'Difference between the average CO₂ with and without presence in the same room. It does not prove the cause.',
    missing: 'Needs a CO₂ sensor and a presence sensor in the same room.',
  },
  cycles: {
    roles: ['cycle', 'plug'],
    facts: ['cycles'],
    shows:
      'Number of appliance runs that ended. It does not tell whether the program finished. A count from a power plug is an estimate.',
    missing: 'Needs an appliance that reports its cycle, or a power plug on it.',
  },
  doorbell: {
    roles: ['doorbell'],
    facts: ['doorbell'],
    shows: 'Number of doorbell presses. A press does not prove a visit or a delivery.',
    missing: BELL,
  },
  quiet: {
    roles: ['doorbell'],
    facts: ['doorbell'],
    shows:
      'Longest run of fully measured days without a doorbell press. It does not prove that nobody came.',
    missing: BELL,
  },
  flap: {
    roles: ['flap'],
    facts: ['flap'],
    shows: 'Number of openings of the pet flap. One opening is not always one visit.',
    missing: FLAP,
  },
  flapNight: {
    roles: ['flap'],
    facts: ['flapNight', 'flap'],
    shows:
      'Share of the flap openings between 00:00 and 05:00. One opening is not always one visit.',
    missing: FLAP,
  },
}

// '@' separates a version in a summary id.
export const validRole =
  /^((presence|motion)(:[^:#@]+)?(#.+)?|(co2|grid|plug|cycle|doorbell|flap)(:[^:#@]+)?)$/

export const withoutStream = (role: string) => role.replace(/#.*/, '')

/** The story id of a summary, also of one with an earlier mapping version. */
export const baseOf = (id: string) => id.replace(/@\d+$/, '')

/** The kind and the ':scope', which can be empty, of a role or a story id. */
export function split(name: string): [kind: string, scope: string] {
  const base = withoutStream(name)
  const [kind = ''] = base.split(':')
  return [kind, base.slice(kind.length)]
}

type Rule = {
  kind: Kind
  /** What an entity of kind 'other' must be. */
  domains: string[]
  unit: (unit: string | null) => boolean
  /** The role needs a scope. */
  named?: true
  /** What the owner must do before the role is confirmed. A clear kind has none. */
  question?: string
}

const ROOM = 'Name the room of the sensor.'
const CHOOSE = 'Choose one device, because two selected devices have the same role.'
const MISFIT = 'A selected device no longer fits its role, so choose again or deselect it.'
const READY = 'The selected devices measure what this story needs.'

const unitless = (unit: string | null) => !unit
const binary = { domains: ['binary_sensor'], unit: unitless }

const rules: Record<string, Rule> = {
  presence: { kind: 'presence', ...binary, named: true, question: ROOM },
  motion: { kind: 'motion', ...binary, named: true, question: ROOM },
  co2: {
    kind: 'co2',
    domains: ['sensor'],
    unit: (unit) => unit === 'ppm',
    named: true,
    question: ROOM,
  },
  grid: {
    kind: 'energy',
    domains: ['sensor'],
    unit: isEnergyUnit,
    question: 'Confirm that the energy meter measures grid import, not export or one appliance.',
  },
  plug: {
    kind: 'power',
    domains: ['sensor'],
    unit: isPowerUnit,
    named: true,
    question: 'Name the appliance on the power plug, and set its start and idle power.',
  },
  cycle: { kind: 'cycle', domains: ['sensor', 'binary_sensor'], unit: unitless },
  doorbell: {
    kind: 'doorbell',
    domains: ['event', 'binary_sensor'],
    unit: unitless,
  },
  flap: { kind: 'contact', ...binary, question: 'Confirm that the contact is on a pet flap.' },
}

/** Whether a rule names the unit. Any other unit is free text of the home. */
export const isKnownUnit = (unit: string | null) =>
  !!unit && Object.values(rules).some((rule) => rule.unit(unit))

const fits = (rule: Rule, { id, kind, unit }: Item) =>
  rule.unit(unit) &&
  (kind === rule.kind || (kind === 'other' && rule.domains.includes(id.split('.')[0]!)))

/** The kinds of role that the item can have. Only an item of kind 'other' can have a choice. */
export const fittingKinds = (item: Item) =>
  Object.keys(rules).filter((kind) => fits(rules[kind]!, item))

// The browser and the store hold profiles as JSON, so the types prove nothing.
function validProfile(profile: Partial<Profile> | null | undefined): boolean {
  const { startWatts, idleWatts } = profile ?? {}
  return (
    Number.isFinite(startWatts) &&
    Number.isFinite(idleWatts) &&
    idleWatts! > 0 &&
    startWatts! >= idleWatts!
  )
}

/** What a selected item can be, or null when it fits no story. */
function judge(item: Item) {
  if (item.selected !== true || (item.role && !validRole.test(item.role))) return null
  const [kind, scope] = item.role
    ? split(item.role)
    : [Object.keys(rules).find((k) => rules[k]!.kind === item.kind) ?? '', '']
  const rule = rules[kind]
  if (!rule) return null
  const fit = fits(rule, item)
  // Without a role, there is no earlier choice to ask about.
  if (!fit && !item.role) return null
  const confirmed =
    fit &&
    !!item.role &&
    (!rule.named || scope.slice(1).trim() !== '') &&
    (kind !== 'plug' || validProfile(item.profile))
  return { kind, scope, confirmed, question: fit ? rule.question : MISFIT }
}

/** Whether the item is selected, and has all that its role needs. */
export const isConfirmed = (item: Item) => judge(item)?.confirmed === true

// The full-width twin of each reserved character looks the same, and keeps two names apart.
export const scopeFrom = (name: string) =>
  name.trim().replace(/[:#@]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0))

function unique(name: string, taken: Set<string>): string {
  let result = name
  for (let n = 2; taken.has(result); n++) result = `${name} ${n}`
  taken.add(result)
  return result
}

/**
 * Gives each selected item of an unambiguous kind its role. An item that has a role keeps it,
 * because a changed scope would start a new mapping version.
 */
export function assignRoles(items: Item[]): Item[] {
  const result = items.map((item) => ({ ...item }))
  const selected = result.filter((i) => i.selected === true)
  const open = selected.filter((i) => !i.role && judge(i))
  // A cycle and a plug with one name are one appliance, so a label must not take the name of a plug.
  const taken = new Set(selected.flatMap((i) => i.role?.replace(/^plug/, 'cycle') ?? []))
  for (const item of open) {
    const room = scopeFrom(item.area ?? '')
    if (item.kind === 'doorbell' || item.kind === 'cycle')
      item.role = unique(`${item.kind}:${scopeFrom(item.label) || item.id}`, taken)
    else if (room && item.kind === 'co2') item.role = `co2:${room}`
    else if (room && (item.kind === 'presence' || item.kind === 'motion'))
      item.role = unique(`${item.kind}:${room}#${item.id}`, taken)
  }
  return result
}

/** Temporary names of the selected items, such as 'co2-1', in the given order. */
export function aliasesOf(items: Item[]): Map<string, Item> {
  const counts = new Map<Kind, number>()
  return new Map(
    items
      .filter((i) => i.selected === true)
      .map((item) => {
        const count = (counts.get(item.kind) ?? 0) + 1
        counts.set(item.kind, count)
        return [`${item.kind}-${count}`, item]
      }),
  )
}

type Candidate = NonNullable<ReturnType<typeof judge>> & {
  alias: string
  role: string | null | undefined
}

/** One scope of a story. Null when the scope lacks a device. */
function matchScope(id: string, need: Need, own: Candidate[], all: Candidate[]): Match | null {
  const [story, scope] = split(id)
  // Without a room, any other device of the home can still turn out to be in the same one.
  const near = scope ? own : all
  if (need.together && !need.roles.every((role) => near.some((c) => c.kind === role))) return null
  // A cycle state beats a plug profile, as in `confirm` of selection.ts.
  const cycles = own.filter((c) => c.kind === 'cycle')
  const sources = story === 'cycles' && cycles.length ? cycles : own
  // A device without a role does not hold up one that has it.
  const assigned = sources.filter((c) => c.role)
  const used = assigned.length ? assigned : sources
  const open = used.find((c) => !c.confirmed)
  const shared = new Set(assigned.map((c) => c.role)).size < assigned.length
  return {
    id,
    status: open || shared ? 'confirm' : 'ready',
    aliases: used.map((c) => c.alias),
    reason: open?.question ?? (shared ? CHOOSE : READY),
  }
}

/** Which stories the selected items can tell. Works offline, and never guesses a role. */
export function match(items: Item[]): Match[] {
  const candidates = [...aliasesOf(assignRoles(items))].flatMap(([alias, item]): Candidate[] => {
    const judged = judge(item)
    return judged ? [{ ...judged, alias, role: item.role }] : []
  })
  return Object.entries(needs).flatMap(([story, need]) => {
    const all = candidates.filter((c) => need.roles.includes(c.kind))
    const matches = [...Map.groupBy(all, (c) => c.scope)].flatMap(
      ([scope, own]) => matchScope(story + scope, need, own, all) ?? [],
    )
    const none: Match = { id: story, status: 'missing', aliases: [], reason: need.missing }
    return matches.length ? matches : [none]
  })
}
