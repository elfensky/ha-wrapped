// A fake Supervisor over real HTTP and WebSocket, together with the ingress of Home Assistant Core.
// Like synthetic-home.ts it needs only Node, because the smoke script starts it in a container.
import { once } from 'node:events'
import {
  createServer,
  request,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http'
import { connect, type AddressInfo } from 'node:net'
import { TOKEN } from './synthetic-home.ts'

/** The path of the app in Home Assistant. */
export const INGRESS = '/api/hassio_ingress/fictional-ingress-token'
const CORE = '/core'

/** The version of Supervisor, and the addresses behind it. A test can change them at any time. */
export type Behind = { version: string; home: string; app: string }

function pass(
  address: string,
  headers: IncomingHttpHeaders,
  incoming: IncomingMessage,
  outgoing: ServerResponse,
) {
  const { method } = incoming
  // A kept connection could belong to an app that stopped since.
  const onward = request(address, { method, headers, agent: false }, (reply) => {
    outgoing.writeHead(reply.statusCode!, reply.headers)
    reply.pipe(outgoing)
  })
  onward.on('error', () => {
    if (outgoing.headersSent) outgoing.destroy()
    else outgoing.writeHead(502).end()
  })
  incoming.pipe(onward)
}

/** What `_init_header` in hassio/ingress.py of Core adds, as far as the service reads it. */
const forwarded = (headers: IncomingHttpHeaders) => ({
  ...headers,
  'x-forwarded-host': headers['x-forwarded-host'] || headers.host,
  'x-forwarded-proto': headers['x-forwarded-proto'] || 'http',
})

export async function startSupervisor(port: number, behind: Behind, host?: string) {
  const server = createServer((incoming, outgoing) => {
    const { url = '', headers } = incoming
    if (url.startsWith(`${INGRESS}/`))
      return pass(behind.app + url.slice(INGRESS.length), forwarded(headers), incoming, outgoing)
    if (headers.authorization !== `Bearer ${TOKEN}`) return outgoing.writeHead(401).end()
    if (url === '/info')
      return outgoing.end(JSON.stringify({ result: 'ok', data: { supervisor: behind.version } }))
    if (url.startsWith(`${CORE}/api/`))
      return pass(behind.home + url.slice(CORE.length), headers, incoming, outgoing)
    outgoing.writeHead(404).end()
  })
  server.on('upgrade', ({ url = '', headers }, socket, head) => {
    if (url !== `${CORE}/api/websocket`) return socket.destroy()
    const { hostname, port } = new URL(behind.home)
    const onward = connect(Number(port), hostname, () => {
      const lines = Object.entries(headers).map(([name, value]) => `${name}: ${value}`)
      onward.write([`GET ${url.slice(CORE.length)} HTTP/1.1`, ...lines, '', ''].join('\r\n'))
      onward.write(head)
      onward.pipe(socket).pipe(onward)
    })
    // A connection that fails also closes, and that ends the other one.
    onward.on('error', () => {}).on('close', () => socket.destroy())
    socket.on('error', () => {}).on('close', () => onward.destroy())
  })
  server.listen(port, host)
  await once(server, 'listening')
  return {
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    stop: () => {
      server.close()
      server.closeAllConnections()
    },
  }
}

if (import.meta.main) {
  const { SUPERVISOR_VERSION, HOME_ADDRESS, APP_ADDRESS } = process.env
  await startSupervisor(80, {
    version: SUPERVISOR_VERSION!,
    home: HOME_ADDRESS!,
    app: APP_ADDRESS!,
  })
}
