import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import http, { type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import { configure } from './ai-task.ts'
import { start } from './collector.ts'
import { demoHome } from './demo.ts'
import type { EnergyConfig } from './energy-types.ts'
import { demoEnergy, energyReports } from './energy-service.ts'
import { connect, WrongToken } from './ha.ts'
import { isRecord } from './history.ts'
import { Refusal, routesOf, type Home, type Route } from './routes.ts'
import { openStore } from './store.ts'

type Listener = {
  host: string
  port: number
  /** The folder with the files of the page. */
  assets: string
}
type HomeAssistant = { url: string; token: string; database: string; energy?: EnergyConfig }
/** The origin of an authenticated proxy that admits only the owner, such as https://wrapped.example. */
type Proxy = { publicOrigin?: string }

export type Config = Listener &
  (
    | ({ mode: 'demo' } & Proxy)
    | ({ mode: 'standalone' } & Proxy & HomeAssistant)
    | ({ mode: 'ingress' } & HomeAssistant)
  )

/** The address of Supervisor on the network of every Home Assistant OS, also as IPv6. */
const SUPERVISOR = ['172.30.32.2', '::ffff:172.30.32.2']
const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/i
const MAX_BODY = 1024 * 1024
/** For a whole body. A page sends it in one go. */
const PATIENCE = 10_000
/** For a whole request, also one that was refused and whose rest is dropped. */
const LIMIT = 30_000
/** How long a request can still run after the service was told to stop. */
const GRACE = 3_000

const files = {
  'index.html': 'text/html',
  'main.js': 'text/javascript',
  'style.css': 'text/css',
  'recap.css': 'text/css',
}
type Asset = { type: string; content: Buffer }

async function readAssets(folder: string): Promise<Map<string, Asset>> {
  const assets = new Map<string, Asset>()
  for (const [name, type] of Object.entries(files)) {
    const content = await readFile(join(folder, name)).catch(() => null)
    if (!content) throw new Error(`The folder of the page has no ${name}`)
    assets.set(`/${name}`, { type, content })
  }
  return assets.set('/', assets.get('/index.html')!)
}

const headersFor = (mode: Config['mode']) => ({
  'Content-Security-Policy': [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    // Home Assistant shows an app in a frame of its own origin.
    `frame-ancestors ${mode === 'ingress' ? "'self'" : "'none'"}`,
  ].join('; '),
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
})

/** The origin as a browser writes it, or null. */
const originOf = (scheme: unknown, host: unknown) =>
  scheme === 'http' || scheme === 'https'
    ? (URL.parse(`${scheme}://${host}`)?.origin ?? null)
    : null

/** The origins whose page may change something. Throws when the request may not enter at all. */
function admit(config: Config, { headers, socket }: IncomingMessage): (string | null)[] {
  if (config.mode === 'ingress') {
    if (!SUPERVISOR.includes(socket.remoteAddress ?? ''))
      throw new Refusal(403, 'Open this app from the sidebar of Home Assistant')
    // Home Assistant sets both for its own page, and no page can set them in a browser.
    return [originOf(headers['x-forwarded-proto'], headers['x-forwarded-host'])]
  }
  const { publicOrigin = null } = config
  const { host = '' } = headers
  if (LOOPBACK.test(host)) return [originOf('http', host), publicOrigin]
  if (publicOrigin && host.toLowerCase() === new URL(publicOrigin).host) return [publicOrigin]
  // A foreign name that points to this address would let its page read everything.
  throw new Refusal(403, 'This address is not allowed')
}

function bodyOf(request: IncomingMessage): Promise<string> {
  const { promise, resolve, reject } = Promise.withResolvers<string>()
  const chunks: Buffer[] = []
  let size = 0
  const late = () => reject(new Refusal(408, 'The request took too long'))
  const timer = setTimeout(late, PATIENCE)
  request.on('data', (chunk: Buffer) => {
    size += chunk.length
    if (size <= MAX_BODY) return chunks.push(chunk)
    // The rest is read and dropped, because a closed connection can lose the reply.
    chunks.length = 0
    reject(new Refusal(413, 'The request is too large'))
  })
  request.on('end', () => resolve(Buffer.concat(chunks).toString()))
  request.on('close', () => reject(new Refusal(400, 'The request is not complete')))
  return promise.finally(() => clearTimeout(timer))
}

async function recordOf(request: IncomingMessage): Promise<Record<string, unknown>> {
  const text = await bodyOf(request)
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    body = null
  }
  if (!isRecord(body)) throw new Refusal(400, 'The request is not a JSON object')
  return body
}

const JSON_TYPE = 'application/json'

type Service = { config: Config; assets: Map<string, Asset>; routes: Map<string, Route> }

/** Answers a request, or throws. No check after `admit` runs for a request that may not enter. */
async function answer(
  { config, assets, routes }: Service,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<Asset> {
  const origins = admit(config, request)
  const { method, headers, url = '' } = request
  const [path = '', query = ''] = url.split('?')
  const asset = assets.get(path)
  const route = routes.get(path)
  const site = headers['sec-fetch-site'] ?? 'none'
  // Another page cannot read the reply, but its request would end an approval and log in to Home
  // Assistant. A browser leaves the header out for an http address that is not loopback.
  if (path.startsWith('/api/') && site !== 'same-origin' && site !== 'none')
    throw new Refusal(403, 'Another page may not use this service')
  if (method === 'POST') {
    // A page of another site can send a request, but not with this origin.
    if (!headers.origin || !origins.includes(headers.origin))
      throw new Refusal(403, 'This page may not change anything here')
    if (headers['content-type']?.split(';')[0]!.trim().toLowerCase() !== JSON_TYPE)
      throw new Refusal(415, 'The request must be JSON')
  }
  if (!asset && !route) throw new Refusal(404, 'There is nothing at this address')
  const allowed = route?.method ?? 'GET'
  if (method !== allowed) {
    response.setHeader('Allow', allowed)
    throw new Refusal(405, 'This method is not allowed here')
  }
  if (asset) return asset
  const reply =
    route!.method === 'GET'
      ? await route!.answer(new URLSearchParams(query))
      : await route!.answer(await recordOf(request))
  return { type: JSON_TYPE, content: Buffer.from(JSON.stringify(reply)) }
}

/** Only a code of Node. A message can hold a token, a name or a path. */
function kindOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === 'string' && /^[A-Z_]{1,40}$/.test(code) ? code : 'unexpected error'
}

function refusalFor(error: unknown, { method, url = '' }: IncomingMessage): Refusal {
  if (error instanceof Refusal && error.status < 500) return error
  const failure = error instanceof Refusal ? error : null
  console.warn(`${method} ${url.split('?')[0]} failed: ${failure?.message ?? kindOf(error)}`)
  return failure ?? new Refusal(500, 'The service failed. Try again, or read its log.')
}

async function handle(service: Service, request: IncomingMessage, response: ServerResponse) {
  let status = 200
  let reply: Asset
  try {
    reply = await answer(service, request, response)
  } catch (error) {
    const refusal = refusalFor(error, request)
    status = refusal.status
    reply = { type: JSON_TYPE, content: Buffer.from(JSON.stringify({ error: refusal.message })) }
  }
  response.setHeader('Content-Type', `${reply.type}; charset=utf-8`)
  response.statusCode = status
  response.end(reply.content)
}

/** The home of the owner. `collect` starts the collector, and `close` ends all. */
function realHome({ url, token, database, energy }: HomeAssistant) {
  const store = openStore(database)
  const stopping = new AbortController()
  const open = () => connect(url, token)
  const look = async () => {
    const source = await open()
    try {
      return { info: source.info, inventory: await source.inventory() }
    } finally {
      source.close()
    }
  }
  const home: Home = {
    demo: false,
    energy: energy && energyReports(energy, store, open),
    store,
    look: () =>
      look().catch((error: unknown) => {
        throw new Refusal(
          502,
          error instanceof WrongToken
            ? 'Home Assistant rejected the access token. Check the token, then restart this service.'
            : 'Home Assistant did not give its devices. Check its address and the connection.',
        )
      }),
  }
  return {
    home,
    // Not awaited, because the stored recaps must not wait for Home Assistant.
    collect: () => void start(open, store, undefined, stopping.signal),
    close: () => {
      stopping.abort()
      store.close()
    },
  }
}

/** Resolves when the service listens. It then ends with `stopServer`. */
export async function createServer(config: Config): Promise<Server> {
  const assets = await readAssets(config.assets)
  if (config.mode !== 'demo') configure(config.url, config.token)
  const { home, collect, close } =
    config.mode === 'demo'
      ? { home: { ...demoHome(), energy: demoEnergy() }, collect: () => {}, close: () => {} }
      : realHome(config)
  const service = { config, assets, routes: routesOf(home) }
  const headers = new Headers(headersFor(config.mode))
  const server = http.createServer({ requestTimeout: LIMIT }, (request, response) => {
    response.setHeaders(headers)
    void handle(service, request, response)
  })
  // This event comes after the last connection ended.
  server.once('close', close)
  try {
    server.listen(config.port, config.host)
    await once(server, 'listening')
  } catch (error) {
    close()
    throw error
  }
  collect()
  return server
}

/** Stops accepting, then stops the collector and closes the store. */
export async function stopServer(server: Server): Promise<void> {
  const closed = once(server, 'close')
  server.close()
  const timer = setTimeout(() => server.closeAllConnections(), GRACE)
  await closed
  clearTimeout(timer)
}
