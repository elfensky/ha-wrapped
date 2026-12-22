import {
  isEnergyUnit,
  isPowerUnit,
  isRecord,
  instant,
  missing,
  observer,
  parseState,
  readHistory,
  text,
  type State,
} from './history.ts'
import type { Observation, Profile } from './measure.ts'
import type { Window } from './time.ts'

export type Kind =
  'presence' | 'motion' | 'co2' | 'energy' | 'power' | 'contact' | 'doorbell' | 'cycle' | 'other'

export type Item = {
  /** The entity id. */
  id: string
  /** Survives a rename of the entity. */
  registryId: string | null
  area: string | null
  label: string
  kind: Kind
  unit: string | null
  /** The confirmed measure.ts role. Inventory leaves it unset. */
  role?: string | null
  selected?: boolean
  profile?: Profile
}

export type Inventory = { mode: 'registry' | 'manual'; items: Item[] }

export type Source = {
  info: { name: string; zone: string }
  inventory: () => Promise<Inventory>
  history: (items: Item[], w: Window) => Promise<Observation[]>
  /** Cumulative hourly kWh totals for the selected statistics between two instants in milliseconds. */
  energySums?: (ids: string[], start: number, end: number) => Promise<unknown>
  /**
   * Emits the current state of every item, then changes, and returns a cancel function. A
   * watch that cannot start, or an `emit` that throws, ends the connection. `ping` then
   * rejects with the reason.
   *
   * `gone` gets the id of an entity that Home Assistant removed or does not have, before any state
   * of another entity that takes the id. `at` is the time of the removal, or
   * null when it is not known.
   */
  watch: (
    items: Item[],
    emit: (e: Observation) => void,
    gone?: (entity: string, at: number | null) => void,
  ) => () => void
  /** Rejects when the connection is lost or slow. */
  ping: () => Promise<void>
  close: () => void
}

type Socket = EventTarget & { send: (data: string) => void; close: () => void }

export type Transport = {
  fetch: (url: string, init: RequestInit) => Promise<Response>
  WebSocket: new (url: string) => Socket
}

type Params = Record<string, unknown>

const QUICK = 10_000
const PATIENT = 60_000

/** Home Assistant answered, but does not give this data. */
class Refused extends Error {}

/** The owner must act, unless Supervisor rejected its own token, which can last only a short time. */
export class WrongToken extends Error {}

function connection(url: string, token: string, transport: Transport) {
  const socket = new transport.WebSocket(url)
  const pending = new Map<number, PromiseWithResolvers<unknown> & { type: string }>()
  const listeners = new Map<number, (event: unknown) => void>()
  const ready = Promise.withResolvers<void>()
  let ended: Error | null = null
  let nextId = 1

  const end = (reason: Error) => {
    if (ended) return
    ended = reason
    ready.reject(reason)
    for (const { reject } of pending.values()) reject(reason)
    listeners.clear()
    socket.close()
  }

  const command = async (type: string, params: Params = {}, timeout = PATIENT) => {
    if (ended) throw ended
    const id = nextId++
    const reply = { ...Promise.withResolvers<unknown>(), type }
    pending.set(id, reply)
    const late = () => reply.reject(new Error(`Home Assistant did not answer ${type} in time`))
    const timer = setTimeout(late, timeout)
    try {
      socket.send(JSON.stringify({ id, type, ...params }))
      return await reply.promise
    } finally {
      clearTimeout(timer)
      pending.delete(id)
    }
  }

  const subscribe = (params: Params, listener: (event: unknown) => void) => {
    const id = nextId
    listeners.set(id, listener)
    const cancel = () => {
      // The subscription also ends with the connection, so a failure here changes nothing.
      if (listeners.delete(id)) command('unsubscribe_events', { subscription: id }).catch(() => {})
    }
    return { started: command('subscribe_events', params), cancel }
  }

  const receive = (message: Record<string, unknown>) => {
    const id = message.id as number
    const reply = pending.get(id)
    switch (message.type) {
      case 'auth_required':
        return socket.send(JSON.stringify({ type: 'auth', access_token: token }))
      case 'auth_ok':
        return ready.resolve()
      case 'auth_invalid':
        return end(new WrongToken('Home Assistant rejected the access token'))
      case 'event':
        return listeners.get(id)?.(message.event)
      case 'pong':
        return reply?.resolve(null)
      case 'result':
        if (message.success === true) return reply?.resolve(message.result)
        // The reply text can repeat private input, so it stays out of the error.
        return reply?.reject(new Refused(`Home Assistant refused ${reply.type}`))
    }
  }

  const lost = () => end(new Error('The connection to Home Assistant is lost'))
  socket.addEventListener('close', lost)
  socket.addEventListener('error', lost)
  socket.addEventListener('message', (event) => {
    const message = parse((event as MessageEvent<unknown>).data)
    if (!ended && isRecord(message)) receive(message)
  })
  const late = () => end(new Error('Home Assistant did not accept the connection in time'))
  const timer = setTimeout(late, QUICK)
  return {
    ready: ready.promise.finally(() => clearTimeout(timer)),
    ended: () => ended !== null,
    end,
    command,
    subscribe,
  }
}

type Connection = ReturnType<typeof connection>

function parse(data: unknown): unknown {
  try {
    return JSON.parse(String(data))
  } catch {
    return null
  }
}

async function list(ha: Connection, type: string): Promise<unknown[]> {
  const result = await ha.command(type)
  if (!Array.isArray(result)) throw new Refused(`Home Assistant sent an unexpected ${type} reply`)
  return result
}

const contacts = new Set<unknown>(['door', 'window', 'opening'])
// Home Assistant keeps long-term sums, the source of the grid history, only for these.
const sums = new Set<unknown>(['total', 'total_increasing'])
const runs = new Set(['run', 'running', 'in_use'])
const isRun = (option: unknown) => typeof option === 'string' && runs.has(option.toLowerCase())

function kindOf(id: string, unit: string | null, attributes: Record<string, unknown>): Kind {
  const type = attributes.device_class
  switch (id.split('.')[0]) {
    case 'binary_sensor':
      if (type === 'occupancy' || type === 'presence') return 'presence'
      if (type === 'motion') return 'motion'
      if (contacts.has(type)) return 'contact'
      if (type === 'running') return 'cycle'
      // Home Assistant has no doorbell class for binary sensors.
      return !type && id.includes('doorbell') ? 'doorbell' : 'other'
    case 'event':
      return type === 'doorbell' ? 'doorbell' : 'other'
    case 'sensor':
      if (type === 'carbon_dioxide' && unit === 'ppm') return 'co2'
      if (type === 'energy' && isEnergyUnit(unit) && sums.has(attributes.state_class))
        return 'energy'
      if (type === 'power' && isPowerUnit(unit)) return 'power'
      if (Array.isArray(attributes.options) && attributes.options.some(isRun)) return 'cycle'
  }
  return 'other'
}

type Row = Record<string, unknown>

/** Finds the registry entry and the area of an entity, or is null without registry access. */
async function readRegistry(ha: Connection) {
  const read = async (name: string, key: string) => {
    const rows = await list(ha, `config/${name}_registry/list`)
    return new Map(rows.filter(isRecord).map((row): [unknown, Row] => [row[key], row]))
  }
  try {
    const [areas, devices, entities] = await Promise.all([
      read('area', 'area_id'),
      read('device', 'id'),
      read('entity', 'entity_id'),
    ])
    return (id: string) => {
      const entity = entities.get(id)
      const device = devices.get(text(entity?.device_id))
      const parent = devices.get(text(device?.parent_device_id))
      const area = text(entity?.area_id) ?? text(device?.area_id) ?? text(parent?.area_id)
      return { registryId: text(entity?.id), area: text(areas.get(area)?.name) }
    }
  } catch (error) {
    if (error instanceof Refused) return null
    throw error
  }
}

async function readInventory(ha: Connection): Promise<Inventory> {
  const [states, find] = await Promise.all([list(ha, 'get_states'), readRegistry(ha)])
  const items = states.flatMap((row): Item[] => {
    const state = parseState(row)
    if (!state || !isRecord(row)) return []
    const { id, unit } = state
    const attributes = isRecord(row.attributes) ? row.attributes : {}
    const kind = kindOf(id, unit, attributes)
    const { registryId, area } = find?.(id) ?? { registryId: null, area: null }
    return [{ id, registryId, area, label: text(attributes.friendly_name) ?? id, kind, unit }]
  })
  return { mode: find ? 'registry' : 'manual', items }
}

/** The new state in an event of a selected entity. Every other event gives null. */
function changeIn(event: unknown, selected: Set<unknown>): State | null {
  if (!isRecord(event) || !isRecord(event.data)) return null
  const { entity_id: id, new_state: next } = event.data
  if (typeof id !== 'string' || !selected.has(id)) return null
  if (next !== null) return parseState(next)
  const removed = instant(event.time_fired)
  return removed && missing(id, removed)
}

function watch(ha: Connection, ...[items, emit, gone]: Parameters<Source['watch']>): () => void {
  const observers = items.map((item) => ({ id: item.id, observe: observer(item) }))
  const selected = new Set<unknown>(items.map((i) => i.id))
  let cancelled = false
  let early: State[] | null = []

  const tell = (handler: () => void) => {
    if (cancelled || ha.ended()) return
    try {
      handler()
    } catch {
      // Inside a socket listener this would be uncaught and stop the process.
      ha.end(new Error('The observation handler failed'))
    }
  }
  const apply = (state: State) => {
    for (const { id, observe } of observers) {
      const observation = id === state.id ? observe(state) : null
      if (observation) tell(() => emit(observation))
    }
  }
  const subscription = ha.subscribe({ event_type: 'state_changed' }, (event) => {
    const state = changeIn(event, selected)
    // At once, because the snapshot can already have another entity with this id.
    if (state?.absent) tell(() => gone?.(state.id, state.changed.epochMilliseconds))
    if (state && early) early.push(state)
    else if (state) apply(state)
  })
  const start = async () => {
    await subscription.started
    const rows = await list(ha, 'get_states')
    const now = Temporal.Now.instant()
    const states = rows.flatMap((row) => parseState(row) ?? [])
    const snapshot = new Map(states.map((s) => [s.id, s]))
    for (const id of new Set(items.map((i) => i.id))) {
      if (!snapshot.has(id)) tell(() => gone?.(id, null))
      apply(snapshot.get(id) ?? missing(id, now))
    }
    // The snapshot already contains any change that is not newer than its own state.
    for (const state of early ?? []) {
      const known = snapshot.get(state.id)
      if (!known || Temporal.Instant.compare(state.changed, known.changed) > 0) apply(state)
    }
    early = null
  }
  start().catch((error: Error) => {
    if (!cancelled) ha.end(error)
  })
  return () => {
    cancelled = true
    subscription.cancel()
  }
}

function infoFrom(config: unknown): Source['info'] {
  const name = isRecord(config) && text(config.location_name)
  const zone = isRecord(config) && text(config.time_zone)
  try {
    if (name && zone && Temporal.Now.zonedDateTimeISO(zone)) return { name, zone }
  } catch {
    // An unknown time zone throws, and is as unusable as none.
  }
  throw new Error('Home Assistant sent an unusable configuration')
}

/** The address of a Home Assistant without a final slash. Throws when it is not an HTTP address. */
export function baseOf(url: string): string {
  const address = URL.parse(url)
  if (!address || !/^https?:$/.test(address.protocol)) {
    throw new Error('The Home Assistant address must start with http:// or https://')
  }
  return address.origin + address.pathname.replace(/\/+$/, '')
}

/** Logs in to Home Assistant. No error of the source contains the token. */
export async function connect(
  url: string,
  token: string,
  transport: Transport = globalThis,
): Promise<Source> {
  const base = baseOf(url)
  const get = async (path: string): Promise<unknown> => {
    const request = {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(PATIENT),
    }
    // The original errors can quote the request headers.
    const response = await transport.fetch(base + path, request).catch(() => null)
    if (!response) throw new Error('The Home Assistant history request failed')
    if (!response.ok) {
      throw new Error(`Home Assistant refused the history request (${response.status})`)
    }
    return response.json().catch(() => null)
  }

  const ha = connection(`${base.replace(/^http/, 'ws')}/api/websocket`, token, transport)
  await ha.ready
  try {
    const info = infoFrom(await ha.command('get_config', {}, QUICK))
    return {
      info,
      inventory: () => readInventory(ha),
      history: (items, w) => readHistory({ command: ha.command, get }, items, w),
      energySums: (ids, start, end) =>
        ha.command('recorder/statistics_during_period', {
          start_time: new Date(start).toISOString(),
          end_time: new Date(end).toISOString(),
          statistic_ids: ids,
          period: 'hour',
          units: { energy: 'kWh' },
          types: ['sum'],
        }),
      watch: (...watched) => watch(ha, ...watched),
      ping: async () => void (await ha.command('ping', {}, QUICK)),
      close: () => ha.end(new Error('The connection to Home Assistant is closed')),
    }
  } catch (error) {
    ha.end(new Error('The connection to Home Assistant is closed'))
    throw error
  }
}
