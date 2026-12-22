import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { request, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach } from 'vitest'
import { createServer, stopServer, type Config } from '../src/server.ts'

export const SECRET = 'fixture-secret'

/** A folder with a page and a file that the service must never serve. */
export const folder = mkdtempSync(join(tmpdir(), 'wrapped-'))
for (const name of ['index.html', 'main.js', 'style.css', 'recap.css', 'private.txt'])
  writeFileSync(join(folder, name), `content of ${name}`)
afterAll(() => rmSync(folder, { recursive: true, force: true }))

const servers = new Set<Server>()
afterEach(async () => {
  await Promise.all([...servers].map(stop))
})

export let server: Server

export async function stop(target = server) {
  servers.delete(target)
  if (target.listening) await stopServer(target)
}

const common = { host: '127.0.0.1', port: 0, assets: folder }
const home = { url: 'http://ha.example:8123', token: SECRET, database: ':memory:' }

type Changes = {
  publicOrigin?: string
  database?: string
  url?: string
  token?: string
  port?: number
}

export async function boot(mode: Config['mode'], more: Changes = {}): Promise<Server> {
  const config: Config =
    mode === 'demo' ? { mode, ...common, ...more } : { mode, ...common, ...home, ...more }
  server = await createServer(config)
  servers.add(server)
  return server
}

/** The next connections seem to come from this address. A test cannot send from it. */
export const from = (address: string) =>
  server.prependListener('connection', (socket) =>
    Object.defineProperty(socket, 'remoteAddress', { value: address }),
  )

export const portOf = (target = server) => (target.address() as AddressInfo).port
export const own = () => `http://127.0.0.1:${portOf()}`

export type Reply = {
  status: number
  headers: IncomingHttpHeaders
  text: string
  /** The parsed reply, or undefined when it is no JSON. */
  json: unknown
}

type Call = {
  method?: string
  headers?: Record<string, string>
  body?: string | Buffer
  /** Sends the headers and the body, but does not end the request. */
  open?: boolean
}

/** One request over HTTP. `fetch` cannot set Host and Origin, which are the subject here. */
export function call(path: string, { method = 'GET', headers, body, open }: Call = {}) {
  const { promise, resolve, reject } = Promise.withResolvers<Reply>()
  const outgoing = request(
    { host: '127.0.0.1', port: portOf(), path, method, headers, agent: false },
    (incoming) => {
      const chunks: Buffer[] = []
      incoming.on('data', (chunk: Buffer) => chunks.push(chunk))
      incoming.on('error', reject)
      incoming.on('end', () => {
        const text = Buffer.concat(chunks).toString()
        let json: unknown
        try {
          json = JSON.parse(text)
        } catch {
          json = undefined
        }
        resolve({ status: incoming.statusCode!, headers: incoming.headers, text, json })
        outgoing.destroy()
      })
    },
  )
  outgoing.on('error', reject)
  if (open) {
    outgoing.flushHeaders()
    if (body) outgoing.write(body)
  } else outgoing.end(body)
  return promise
}

export const get = (path: string, headers?: Record<string, string>) => call(path, { headers })

/** A change as the page sends it, or from another origin. */
export const post = (path: string, body: unknown = {}, origin = own()) =>
  call(path, {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
