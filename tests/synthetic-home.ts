// A synthetic Home Assistant over real HTTP and WebSocket. It imports only Node, because the smoke
// script starts this file alone in a container. The unit tests use fake-home.ts, without a network.
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'

export const TOKEN = 'fictional-token-of-a-synthetic-home'
export const SENSOR = 'binary_sensor.office_presence'

const HOUR = 3_600_000
const DAY = 24 * HOUR
/** Completed days with history. */
const DAYS = 20

const state = (value: string, at: number) => ({
  entity_id: SENSOR,
  state: value,
  attributes: { device_class: 'occupancy', friendly_name: 'Office presence' },
  last_changed: new Date(at).toISOString(),
  last_updated: new Date(at).toISOString(),
})

const results: Record<string, unknown> = {
  get_config: { location_name: 'Synthetic home', time_zone: 'UTC' },
  'config/area_registry/list': [{ area_id: 'office', name: 'Office' }],
  'config/device_registry/list': [],
  'config/entity_registry/list': [{ entity_id: SENSOR, id: 'synthetic-1', area_id: 'office' }],
  subscribe_events: null,
  unsubscribe_events: null,
}

/** Two hours of presence on each day. */
function history(start: number) {
  if (start < Date.now() - DAYS * DAY) return []
  return [state('off', start), state('on', start + 8 * HOUR), state('off', start + 10 * HOUR)]
}

function reply({ id, type, access_token }: Record<string, unknown>) {
  if (type === 'auth') return { type: access_token === TOKEN ? 'auth_ok' : 'auth_invalid' }
  if (type === 'ping') return { id, type: 'pong' }
  const result = type === 'get_states' ? [state('off', Date.now() - HOUR)] : results[String(type)]
  return { id, type: 'result', success: result !== undefined, result }
}

/** A text frame of the server, which has no mask. */
function frame(message: unknown): Buffer {
  const data = Buffer.from(JSON.stringify(message))
  const head = Buffer.from([0x81, 126, data.length >> 8, data.length & 255])
  if (data.length >= 126) return Buffer.concat([head, data])
  return Buffer.concat([Buffer.from([0x81, data.length]), data])
}

/** Reads the masked frames of a client. Each message of this protocol fits in one frame. */
function converse(socket: Duplex) {
  let rest = Buffer.alloc(0)
  socket.on('error', () => socket.destroy())
  socket.on('data', (chunk: Buffer) => {
    rest = Buffer.concat([rest, chunk])
    while (rest.length >= 2) {
      const isLong = (rest[1]! & 127) === 126
      const start = isLong ? 8 : 6
      if (rest.length < start) return
      const end = start + (isLong ? rest.readUInt16BE(2) : rest[1]! & 127)
      if (rest.length < end) return
      if ((rest[0]! & 15) === 8) return socket.end()
      const mask = rest.subarray(start - 4, start)
      const data = rest.subarray(start, end).map((byte, i) => byte ^ mask[i % 4]!)
      socket.write(frame(reply(JSON.parse(Buffer.from(data).toString()))))
      rest = rest.subarray(end)
    }
  })
  socket.write(frame({ type: 'auth_required' }))
}

/** A health check in the container. Any answer counts, because a request without the token gets a 401. */
export const healthOf = (port: number) => [
  'node',
  '-e',
  `fetch('http://127.0.0.1:${port}').then(() => process.exit(0), () => process.exit(1))`,
]

export async function startHome(port: number, host?: string) {
  const sockets = new Set<Duplex>()
  const server = createServer(({ url = '', headers }, response) => {
    const [, start] = /^\/api\/history\/period\/([^?]+)/.exec(url) ?? []
    const isAllowed = headers.authorization === `Bearer ${TOKEN}`
    response.statusCode = !isAllowed ? 401 : start ? 200 : 404
    response.end(isAllowed && start ? JSON.stringify([history(Date.parse(start))]) : '')
  })
  server.on('upgrade', ({ headers }, socket) => {
    // The fixed text comes from RFC 6455.
    const accept = createHash('sha1')
      .update(`${headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64')
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    )
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    converse(socket)
  })
  server.listen(port, host)
  await once(server, 'listening')
  return {
    port: (server.address() as AddressInfo).port,
    stop: async () => {
      const closed = once(server, 'close')
      server.close()
      server.closeAllConnections()
      // The server does not close a connection that became a WebSocket.
      for (const socket of sockets) socket.destroy()
      await closed
    },
  }
}

if (import.meta.main) {
  const { stop } = await startHome(8123)
  process.on('SIGTERM', () => void stop())
}
