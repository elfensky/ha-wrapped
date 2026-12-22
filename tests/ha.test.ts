import { afterEach, describe, expect, it, vi } from 'vitest'
import { connect, type Item, type Transport } from '../src/ha.ts'
import { deltaKwh, normalise, supports } from '../src/history.ts'
import { reduceDay, type Observation } from '../src/measure.ts'
import type { Window } from '../src/time.ts'

const token = 'fictional-token-1234'
const url = 'http://ha.example:8123/'
const HOUR = 3_600_000

type Json = Record<string, unknown>

const iso = (time: string) => `2026-12-14T${time}+00:00`
const ms = (time: string) => Date.parse(iso(time))
const state = (entity_id: string, value: string, time = '08:00:00', attributes: Json = {}) => ({
  entity_id,
  state: value,
  attributes,
  last_changed: iso(time),
  last_updated: iso(time),
})
const item = (id: string, role: string, unit: string | null = null): Item => ({
  id,
  registryId: null,
  area: null,
  label: id,
  kind: 'other',
  unit,
  role,
})
const day: Window = {
  start: ms('00:00:00'),
  end: ms('00:00:00') + 24 * HOUR,
  zone: 'UTC',
  period: 'day',
}

/** Enough of Home Assistant to fail a client that breaks the message order. */
class FakeHome {
  states: unknown[] = []
  replies: Record<string, (message: Json) => unknown> = {
    get_config: () => ({ location_name: 'Fictional House', time_zone: 'Europe/Brussels' }),
    get_states: () => this.states,
    subscribe_events: () => null,
    unsubscribe_events: () => null,
  }
  denied = new Set<string>()
  silent = new Set<string>()
  acceptedToken = token
  sent: Json[] = []
  requests: { url: URL; authorization: string | null }[] = []
  rest: () => Response | Promise<Response> = () => Response.json([])
  socketUrl = ''
  socket = new EventTarget()
  phase: 'auth' | 'commands' | 'closed' = 'closed'
  lastId = 0

  accept(socket: EventTarget, address: string) {
    this.socket = socket
    this.socketUrl = address
    this.phase = 'auth'
    this.lastId = 0
    queueMicrotask(() => this.push({ type: 'auth_required', ha_version: '2026.12.1' }))
  }

  push(message: unknown) {
    const data = typeof message === 'string' ? message : JSON.stringify(message)
    this.socket.dispatchEvent(new MessageEvent('message', { data }))
  }

  drop() {
    if (this.phase === 'closed') return
    this.phase = 'closed'
    this.socket.dispatchEvent(new Event('close'))
  }

  change(new_state: unknown, entity_id = (new_state as Json).entity_id, time = '09:00:00') {
    const data = { entity_id, old_state: null, new_state }
    this.push({
      id: this.sent.find((m) => m.type === 'subscribe_events')?.id,
      type: 'event',
      event: { event_type: 'state_changed', time_fired: iso(time), data },
    })
  }

  receive(message: Json) {
    if (this.phase === 'auth') this.login(message)
    else this.command(message)
  }

  login(message: Json) {
    expect(message).toEqual({ type: 'auth', access_token: token })
    const accepted = this.acceptedToken === token
    if (accepted) this.phase = 'commands'
    queueMicrotask(() => {
      if (accepted) return this.push({ type: 'auth_ok', ha_version: '2026.12.1' })
      this.push({ type: 'auth_invalid', message: `Invalid access token ${token}` })
      this.drop()
    })
  }

  command(message: Json) {
    const { id, type } = message as { id: number; type: string }
    expect(this.phase).toBe('commands')
    expect(id).toBeGreaterThan(this.lastId)
    this.lastId = id
    this.sent.push(message)
    if (this.silent.has(type)) return
    queueMicrotask(() => {
      if (type === 'ping') return this.push({ id, type: 'pong' })
      const reply = this.replies[type]
      if (reply && !this.denied.has(type)) {
        return this.push({ id, type: 'result', success: true, result: reply(message) })
      }
      const error = { code: 'unauthorized', message: `Unauthorized ${token}` }
      this.push({ id, type: 'result', success: false, error })
    })
  }
}

const transportOf = (home: FakeHome): Transport => ({
  fetch: async (input, init) => {
    const authorization = new Headers(init?.headers).get('authorization')
    home.requests.push({ url: new URL(String(input)), authorization })
    return home.rest()
  },
  WebSocket: class extends EventTarget {
    constructor(address: string) {
      super()
      home.accept(this, address)
    }
    send(data: string) {
      home.receive(JSON.parse(data) as Json)
    }
    close() {
      home.drop()
    }
  },
})

const registries = {
  'config/area_registry/list': () => [{ area_id: 'office', name: 'Office' }, 'malformed'],
  'config/device_registry/list': () => [
    { id: 'device-1', area_id: 'office' },
    { id: 'device-2', area_id: null, parent_device_id: 'device-1' },
    { area_id: 'office' },
  ],
  'config/entity_registry/list': () => [
    { id: 'reg-1', entity_id: 'sensor.office_co2', area_id: null, device_id: 'device-1' },
    { id: 'reg-2', entity_id: 'binary_sensor.office', area_id: null, device_id: 'device-2' },
    null,
  ],
}

const open = (home: FakeHome) => connect(url, token, transportOf(home))

/** One permitted state, and registries that are readable only with status 200. */
function fakeSource(status: number) {
  const home = new FakeHome()
  home.states = [state('light.permitted', 'on')]
  Object.assign(home.replies, registries)
  if (status !== 200) home.denied = new Set(Object.keys(registries))
  return { inventory: async () => (await open(home)).inventory() }
}

const settle = () => new Promise((resolve) => setImmediate(resolve))

async function watching(home: FakeHome, items: Item[]) {
  const source = await open(home)
  const seen: Observation[] = []
  const cancel = source.watch(items, (e) => seen.push(e))
  await settle()
  return { source, seen, cancel, values: () => seen.map((e) => e.value) }
}

/** The message of a rejection, which must be short and free of the token. */
async function failure(promise: Promise<unknown>) {
  const error: unknown = await promise.then(
    () => null,
    (e: unknown) => e,
  )
  if (!(error instanceof Error)) throw new Error('Expected a rejection with an Error')
  expect(`${error.message} ${error.stack} ${String(error.cause)}`).not.toContain(token)
  expect(error.message.length).toBeLessThan(100)
  return error.message
}

afterEach(() => {
  vi.useRealTimers()
})

it('Denied registries preserve manual selection', async () => {
  expect((await fakeSource(403).inventory()).mode).toBe('manual')
})
it('Counter resets never become negative imports', () => {
  expect(deltaKwh(300, 2, 'kWh')).toBeNull()
})
it('Hourly means cannot establish threshold time', () => {
  expect(supports('co2', 'hourly_mean')).toBe(false)
})

describe('connection', () => {
  it('logs in, then reads the instance name and time zone', async () => {
    const home = new FakeHome()
    const source = await open(home)
    expect(source.info).toEqual({ name: 'Fictional House', zone: 'Europe/Brussels' })
    expect(home.socketUrl).toBe('ws://ha.example:8123/api/websocket')
    expect(home.sent.map((m) => m.type)).toEqual(['get_config'])
  })

  it('keeps a path prefix and uses a secure socket for https', async () => {
    const home = new FakeHome()
    await connect('https://example.test/home/', token, transportOf(home))
    expect(home.socketUrl).toBe('wss://example.test/home/api/websocket')
  })

  it.each(['ftp://ha.example', 'ws://ha.example', 'not a url', ''])('refuses %j', async (bad) => {
    expect(await failure(connect(bad, token, transportOf(new FakeHome())))).toMatch(/http/)
  })

  it('reports a failed login without the token', async () => {
    const home = new FakeHome()
    home.acceptedToken = 'another-fictional-token'
    expect(await failure(open(home))).toBe('Home Assistant rejected the access token')
  })

  it.each([
    [null],
    [{ time_zone: 'Europe/Brussels' }],
    [{ location_name: 'Fictional House', time_zone: 'Mars/Base' }],
  ])('refuses the configuration %j and closes the connection', async (config) => {
    const home = new FakeHome()
    home.replies.get_config = () => config
    expect(await failure(open(home))).toMatch(/configuration/)
    expect(home.phase).toBe('closed')
  })

  it('stops waiting for a server that never starts the login', async () => {
    vi.useFakeTimers()
    const { fetch } = transportOf(new FakeHome())
    const WebSocket = class extends EventTarget {
      send() {}
      close() {}
    }
    const result = failure(connect(url, token, { fetch, WebSocket }))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await result).toMatch(/in time/)
  })

  it('answers a ping, and rejects one on a slow or lost connection', async () => {
    vi.useFakeTimers()
    const home = new FakeHome()
    const source = await open(home)
    await expect(source.ping()).resolves.toBeUndefined()
    home.silent.add('ping')
    const slow = failure(source.ping())
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await slow).toMatch(/in time/)
    const pending = failure(source.ping())
    home.drop()
    expect(await pending).toMatch(/lost/)
    expect(await failure(source.ping())).toMatch(/lost/)
  })

  it('rejects commands after close', async () => {
    const source = await open(new FakeHome())
    source.close()
    expect(await failure(source.ping())).toMatch(/closed/)
  })

  it('ignores malformed messages', async () => {
    const home = new FakeHome()
    const source = await open(home)
    for (const bad of ['{', 'null', '[]', '{"type":"result","id":"x"}', '{"type":"event"}'])
      home.push(bad)
    await expect(source.ping()).resolves.toBeUndefined()
  })
})

describe('inventory', () => {
  const states = [
    state('sensor.office_co2', '600', '08:00:00', {
      friendly_name: 'Office CO₂',
      device_class: 'carbon_dioxide',
      unit_of_measurement: 'ppm',
    }),
    state('binary_sensor.office', 'on', '08:00:00', { device_class: 'occupancy' }),
    state('light.office', 'on'),
    { entity_id: 'sensor.malformed' },
  ]

  it('joins areas, devices and entities, and leaves out unsupported kinds', async () => {
    const home = new FakeHome()
    home.states = states
    Object.assign(home.replies, registries)
    expect(await (await open(home)).inventory()).toEqual({
      mode: 'registry',
      items: [
        {
          id: 'sensor.office_co2',
          registryId: 'reg-1',
          area: 'Office',
          label: 'Office CO₂',
          kind: 'co2',
          unit: 'ppm',
        },
        {
          id: 'binary_sensor.office',
          registryId: 'reg-2',
          area: 'Office',
          label: 'binary_sensor.office',
          kind: 'presence',
          unit: null,
        },
      ],
    })
  })

  it('falls back to every permitted state when one registry is denied', async () => {
    const home = new FakeHome()
    home.states = states
    Object.assign(home.replies, registries)
    home.denied.add('config/device_registry/list')
    const { mode, items } = await (await open(home)).inventory()
    expect(mode).toBe('manual')
    expect(items.map((i) => [i.id, i.kind, i.registryId, i.area])).toEqual([
      ['sensor.office_co2', 'co2', null, null],
      ['binary_sensor.office', 'presence', null, null],
      ['light.office', 'other', null, null],
    ])
  })

  it('does not mistake a lost connection for a denied registry', async () => {
    const home = new FakeHome()
    const source = await open(home)
    home.silent = new Set(Object.keys(registries))
    const result = failure(source.inventory())
    await settle()
    home.drop()
    expect(await result).toMatch(/lost/)
  })

  it.each([
    ['binary_sensor.a', { device_class: 'presence' }, 'presence'],
    ['binary_sensor.a', { device_class: 'motion' }, 'motion'],
    ['binary_sensor.a', { device_class: 'door' }, 'contact'],
    ['binary_sensor.a', { device_class: 'opening' }, 'contact'],
    ['binary_sensor.a', { device_class: 'running' }, 'cycle'],
    ['binary_sensor.front_doorbell', {}, 'doorbell'],
    ['event.front', { device_class: 'doorbell' }, 'doorbell'],
    ['event.front', { device_class: 'button' }, 'other'],
    ['sensor.a', { device_class: 'energy', unit_of_measurement: 'MWh' }, 'energy'],
    ['sensor.a', { device_class: 'energy', unit_of_measurement: 'GJ' }, 'other'],
    ['sensor.a', { device_class: 'power', unit_of_measurement: 'kW' }, 'power'],
    ['sensor.a', { device_class: 'enum', options: ['ready', 'run', 'pause'] }, 'cycle'],
    ['sensor.a', { device_class: 'enum', options: ['low', 'high'] }, 'other'],
    ['sensor.a', { device_class: 'enum', options: 'run' }, 'other'],
  ])('sees %s with %j as %s', async (id, attributes, kind) => {
    const home = new FakeHome()
    home.states = [state(id, 'unknown', '08:00:00', attributes)]
    const { items } = await (await open(home)).inventory()
    expect(items.map((i) => i.kind)).toEqual([kind])
  })
})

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
    expect(press(iso('09:00:00'), 'unknown')).toBe('available')
    expect(press('ringing', iso('08:00:00'))).toBeNull()
  })
})

describe('evidence rules', () => {
  it('computes energy deltas in kWh', () => {
    expect(deltaKwh(1000, 1500, 'Wh')).toBe(0.5)
    expect(deltaKwh(1, 1.5, 'MWh')).toBe(500)
    expect(deltaKwh(5, 5, 'kWh')).toBe(0)
    expect(deltaKwh(1, 2, 'm³')).toBeNull()
    expect(deltaKwh(NaN, 2, 'kWh')).toBeNull()
  })

  it.each([
    ['co2', 'state', true],
    ['air', 'hourly_sum', false],
    ['airGap', 'hourly_mean', false],
    ['grid', 'state', true],
    ['grid', 'hourly_sum', true],
    ['gridNight', 'hourly_sum', true],
    ['grid', 'hourly_mean', false],
    ['presence', 'state', true],
    ['doorbell', 'hourly_sum', false],
    ['grid', 'daily', false],
  ])('%s from %s: %s', (metric, resolution, expected) => {
    expect(supports(metric, resolution)).toBe(expected)
  })
})

describe('watch', () => {
  const motion = item('binary_sensor.hall', 'motion:hall')
  const bell = item('event.front', 'doorbell')

  it('emits the snapshot of every item first, then changes', async () => {
    const home = new FakeHome()
    home.states = [state('light.private', 'on'), state(motion.id, 'off')]
    const { seen } = await watching(home, [motion, bell])
    expect(seen).toMatchObject([
      { role: 'motion:hall', value: 'off', at: ms('08:00:00') },
      { role: 'doorbell', value: null },
    ])
    home.change(state(motion.id, 'on', '09:00:00'))
    expect(seen[2]).toMatchObject({ role: 'motion:hall', value: 'on', at: ms('09:00:00') })
    expect(home.sent.find((m) => m.type === 'subscribe_events')).toMatchObject({
      event_type: 'state_changed',
    })
  })

  it('loses no change between the subscription and the snapshot', async () => {
    const home = new FakeHome()
    home.replies.get_states = () => {
      home.change(state(motion.id, 'on', '08:10:00'))
      home.change(state(motion.id, 'off', '08:20:00'))
      home.change(state(motion.id, 'on', '08:30:00'))
      return [state(motion.id, 'off', '08:20:00')]
    }
    const { seen } = await watching(home, [motion])
    expect(seen.map((e) => [e.value, e.at])).toEqual([
      ['off', ms('08:20:00')],
      ['on', ms('08:30:00')],
    ])
  })

  it('drops unselected, malformed and attribute-only events', async () => {
    const home = new FakeHome()
    home.states = [state(motion.id, 'off')]
    const { seen } = await watching(home, [motion])
    home.change(state('binary_sensor.private', 'on', '09:00:00'))
    home.change({ entity_id: motion.id, state: 5, last_changed: iso('09:00:00') })
    home.change({ ...state(motion.id, 'on'), last_changed: 'yesterday' })
    home.change(undefined, motion.id)
    home.change({ ...state(motion.id, 'off'), attributes: { battery: 80 } })
    expect(seen).toHaveLength(1)
  })

  it('treats a removed entity as unknown', async () => {
    const home = new FakeHome()
    home.states = [state(motion.id, 'on')]
    const { seen } = await watching(home, [motion])
    home.change(null, motion.id, '09:30:00')
    expect(seen[1]).toMatchObject({ value: null, at: ms('09:30:00') })
  })

  it('counts presses, but not the first state after the doorbell was unavailable', async () => {
    const home = new FakeHome()
    home.states = [state(bell.id, iso('07:00:00'), '07:00:00')]
    const { values } = await watching(home, [bell])
    home.change(state(bell.id, iso('09:00:00'), '09:00:00'))
    home.change(state(bell.id, 'unavailable', '09:10:00'))
    home.change(state(bell.id, iso('09:00:00'), '09:20:00'))
    home.change(state(bell.id, iso('09:30:00'), '09:30:00'))
    expect(values()).toEqual(['available', 'press', null, 'available', 'press'])
  })

  it('reads the unit of each live state', async () => {
    const plug = item('sensor.washer', 'plug:washer', 'W')
    const home = new FakeHome()
    home.states = [state(plug.id, '50', '08:00:00', { unit_of_measurement: 'W' })]
    const { values } = await watching(home, [plug])
    home.change(state(plug.id, '1.5', '09:00:00', { unit_of_measurement: 'kW' }))
    expect(values()).toEqual([50, 1500])
  })

  it('emits nothing after cancel, and unsubscribes once', async () => {
    const home = new FakeHome()
    home.states = [state(motion.id, 'off')]
    const { source, seen, cancel } = await watching(home, [motion])
    cancel()
    cancel()
    home.change(state(motion.id, 'on', '09:00:00'))
    await settle()
    expect(seen).toHaveLength(1)
    const subscription = home.sent.find((m) => m.type === 'subscribe_events')
    expect(home.sent.filter((m) => m.type === 'unsubscribe_events')).toMatchObject([
      { subscription: subscription?.id },
    ])
    await expect(source.ping()).resolves.toBeUndefined()
  })

  it('emits nothing when cancelled before the snapshot', async () => {
    const home = new FakeHome()
    home.states = [state(motion.id, 'off')]
    const source = await open(home)
    const emit = vi.fn()
    source.watch([motion], emit)()
    await settle()
    expect(emit).not.toHaveBeenCalled()
    await expect(source.ping()).resolves.toBeUndefined()
  })

  it('emits nothing after a lost connection', async () => {
    const home = new FakeHome()
    home.states = [state(motion.id, 'off')]
    const { source, seen, cancel } = await watching(home, [motion])
    home.drop()
    home.change(state(motion.id, 'on', '09:00:00'))
    cancel()
    await settle()
    expect(seen).toHaveLength(1)
    expect(await failure(source.ping())).toMatch(/lost/)
  })

  it('emits no snapshot when the connection is lost right after it arrives', async () => {
    const home = new FakeHome()
    const source = await open(home)
    home.silent.add('get_states')
    const emit = vi.fn()
    source.watch([motion], emit)
    await settle()
    home.push({ id: home.lastId, type: 'result', success: true, result: [state(motion.id, 'on')] })
    home.drop()
    await settle()
    expect(emit).not.toHaveBeenCalled()
  })

  it('fails the connection when the subscription is refused', async () => {
    const home = new FakeHome()
    home.denied.add('subscribe_events')
    const { source, seen } = await watching(home, [motion])
    expect(seen).toEqual([])
    expect(await failure(source.ping())).toMatch(/refused subscribe_events/)
  })

  it('refuses an item without a confirmed role', async () => {
    const source = await open(new FakeHome())
    expect(() => source.watch([{ ...motion, role: null }], () => {})).toThrow(/role/)
    expect(() => source.watch([item('sensor.a', 'solar')], () => {})).toThrow(/role/)
  })
})

describe('history', () => {
  const motion = item('binary_sensor.hall', 'motion:hall')
  const grid = item('sensor.grid', 'grid', 'Wh')

  const read = async (home: FakeHome, items: Item[], w = day) =>
    (await open(home)).history(items, w)

  it('asks for all changes of the selected entities, with the token in a header only', async () => {
    const home = new FakeHome()
    await read(home, [motion, item('sensor.co2', 'co2', 'ppm')])
    expect(home.requests).toHaveLength(1)
    const { url: address, authorization } = home.requests[0]!
    expect(address.pathname).toBe('/api/history/period/2026-12-14T00:00:00.000Z')
    expect(Object.fromEntries(address.searchParams)).toEqual({
      filter_entity_id: 'binary_sensor.hall,sensor.co2',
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
    home.rest = () =>
      Response.json([
        [
          state(motion.id, 'off', '00:00:00'),
          state(motion.id, 'on', '02:00:00'),
          { state: 'off' },
          state(motion.id, 'off', '04:00:00'),
        ],
        [state(co2.id, '500', '00:00:00'), state(co2.id, '700', '03:00:00')],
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
