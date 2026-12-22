import { afterEach, describe, expect, it, vi } from 'vitest'
import { connect, WrongToken } from '../src/ha.ts'
import {
  failure,
  FakeHome,
  iso,
  item,
  ms,
  open,
  settle,
  state,
  token,
  transportOf,
  url,
  watching,
} from './fake-home.ts'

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
    { id: 'reg-3', entity_id: 'light.office', area_id: 'office', device_id: null },
    null,
  ],
}

/** One permitted state, and registries that are readable only with status 200. */
function fakeSource(status: number) {
  const home = new FakeHome()
  home.states = [state('light.permitted', 'on')]
  Object.assign(home.replies, registries)
  if (status !== 200) home.denied = new Set(Object.keys(registries))
  return { inventory: async () => (await open(home)).inventory() }
}

afterEach(() => {
  vi.useRealTimers()
})

it('Denied registries preserve manual selection', async () => {
  expect((await fakeSource(403).inventory()).mode).toBe('manual')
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
    await expect(open(home)).rejects.toBeInstanceOf(WrongToken)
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

  it('joins areas, devices and entities, and keeps unsupported kinds', async () => {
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
        {
          id: 'light.office',
          registryId: 'reg-3',
          area: 'Office',
          label: 'light.office',
          kind: 'other',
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

  const energy = { device_class: 'energy', unit_of_measurement: 'MWh' }
  it.each([
    ['binary_sensor.a', { device_class: 'presence' }, 'presence'],
    ['binary_sensor.a', { device_class: 'motion' }, 'motion'],
    ['binary_sensor.a', { device_class: 'door' }, 'contact'],
    ['binary_sensor.a', { device_class: 'opening' }, 'contact'],
    ['binary_sensor.a', { device_class: 'running' }, 'cycle'],
    ['binary_sensor.front_doorbell', {}, 'doorbell'],
    ['event.front', { device_class: 'doorbell' }, 'doorbell'],
    ['event.front', { device_class: 'button' }, 'other'],
    ['sensor.a', { ...energy, state_class: 'total' }, 'energy'],
    ['sensor.a', { ...energy, state_class: 'total_increasing' }, 'energy'],
    ['sensor.a', { ...energy, state_class: 'measurement' }, 'other'],
    ['sensor.a', energy, 'other'],
    ['sensor.a', { ...energy, state_class: 'total', unit_of_measurement: 'GJ' }, 'other'],
    ['sensor.a', { device_class: 'power', unit_of_measurement: 'kW' }, 'power'],
    ['sensor.a', { device_class: 'enum', options: ['ready', 'run', 'pause'] }, 'cycle'],
    ['sensor.a', { device_class: 'enum', options: ['Ready', 'Run', 5] }, 'cycle'],
    ['sensor.a', { device_class: 'enum', options: ['low', 'high'] }, 'other'],
    ['sensor.a', { device_class: 'enum', options: 'run' }, 'other'],
  ])('sees %s with %j as %s', async (id, attributes, kind) => {
    const home = new FakeHome()
    home.states = [state(id, 'unknown', '08:00:00', attributes)]
    const { items } = await (await open(home)).inventory()
    expect(items.map((i) => i.kind)).toEqual([kind])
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

  it('names a removed entity at once, before a new one with its id has a state', async () => {
    const home = new FakeHome()
    const told: unknown[] = []
    const source = await open(home)
    home.replies.get_states = () => {
      home.change(null, motion.id, '08:10:00')
      home.change(state(motion.id, 'on', '08:20:00'))
      return [state(motion.id, 'on', '08:20:00')]
    }
    source.watch(
      [motion, bell],
      (e) => told.push(e.value),
      (id, at) => told.push([id, at]),
    )
    await settle()
    // The bell is absent from the snapshot, so an event about it can be lost.
    expect(told).toEqual([[motion.id, ms('08:10:00')], 'on', [bell.id, null], null])
    home.change(null, motion.id, '09:30:00')
    expect(told.slice(4)).toEqual([[motion.id, ms('09:30:00')], null])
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

  it.each(['snapshot', 'live event'])(
    'ends the connection when emit throws on a %s',
    async (on) => {
      const home = new FakeHome()
      home.states = [state(motion.id, 'off')]
      const source = await open(home)
      let calls = 0
      const emit = () => {
        if (on === 'snapshot' || calls++ > 0) throw new Error(`Handler failed with ${token}`)
      }
      source.watch([motion], emit)
      await settle()
      // The fake dispatches like a browser: an exception in a listener would be uncaught.
      home.change(state(motion.id, 'on', '09:00:00'))
      await settle()
      expect(home.phase).toBe('closed')
      expect(await failure(source.ping())).toMatch(/handler/)
    },
  )
})
