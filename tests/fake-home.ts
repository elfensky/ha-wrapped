import { expect } from 'vitest'
import { connect, type Item, type Transport } from '../src/ha.ts'
import type { Observation } from '../src/measure.ts'

export const token = 'fictional-token-1234'
export const url = 'http://ha.example:8123/'

export type Json = Record<string, unknown>

export const iso = (time: string) => `2026-12-14T${time}+00:00`
export const ms = (time: string) => Date.parse(iso(time))
export const state = (
  entity_id: string,
  value: string,
  time = '08:00:00',
  attributes: Json = {},
) => ({
  entity_id,
  state: value,
  attributes,
  last_changed: iso(time),
  last_updated: iso(time),
})
export const item = (id: string, role: string, unit: string | null = null): Item => ({
  id,
  registryId: null,
  area: null,
  label: id,
  kind: 'other',
  unit,
  role,
})

/** Enough of Home Assistant to fail a client that breaks the message order. */
export class FakeHome {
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
    const event = { event_type: 'state_changed', time_fired: iso(time), data }
    const ended = this.sent.map((m) => m.subscription)
    for (const { type, id } of this.sent)
      if (type === 'subscribe_events' && !ended.includes(id))
        this.push({ id, type: 'event', event })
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

export const transportOf = (home: FakeHome): Transport => ({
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

export const open = (home: FakeHome) => connect(url, token, transportOf(home))

export const settle = () => new Promise((resolve) => setImmediate(resolve))

export async function watching(home: FakeHome, items: Item[]) {
  const source = await open(home)
  const seen: Observation[] = []
  const cancel = source.watch(items, (e) => seen.push(e))
  await settle()
  return { source, seen, cancel, values: () => seen.map((e) => e.value) }
}

/** The message of a rejection, which must be short and free of the token. */
export async function failure(promise: Promise<unknown>) {
  const error: unknown = await promise.then(
    () => null,
    (e: unknown) => e,
  )
  if (!(error instanceof Error)) throw new Error('Expected a rejection with an Error')
  expect(`${error.message} ${error.stack} ${String(error.cause)}`).not.toContain(token)
  expect(error.message.length).toBeLessThan(100)
  return error.message
}
