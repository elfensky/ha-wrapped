import { once } from 'node:events'
import { existsSync, rmSync } from 'node:fs'
import { connect as dial } from 'node:net'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { connect, WrongToken } from '../src/ha.ts'
import { createServer, type Config } from '../src/server.ts'
import { openStore, type Store } from '../src/store.ts'
import type { Recap, Setup } from '../web/api.ts'
import { settle } from './fake-home.ts'
import { boot, call, folder, from, get, own, portOf, post, SECRET, stop } from './fake-service.ts'
import { at, bell, FakeClock, FakeHouse } from './fake-source.ts'

vi.mock('../src/ha.ts', async (original) => ({
  ...(await original<typeof import('../src/ha.ts')>()),
  connect: vi.fn<typeof connect>(),
}))
vi.mock('../src/store.ts', async (original) => {
  const actual = await original<typeof import('../src/store.ts')>()
  return { ...actual, openStore: vi.fn(actual.openStore) }
})

let warn: MockInstance<typeof console.warn>
beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(connect).mockRejectedValue(new Error('offline'))
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const store = () => vi.mocked(openStore).mock.results.at(-1)!.value as Store
const reset = (headers: Record<string, string>) =>
  call('/api/reset', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: '{"confirm":"reset"}',
  })

describe('demo', () => {
  it('avoids HA and storage', async () => {
    await boot('demo')
    const { items, ids } = (await get('/api/inventory')).json as Setup
    const chosen = items.filter((i) => i.selected)
    const replies = [
      await get('/api/recap?period=week&anchor='),
      await post('/api/selection', { items: chosen, ids }),
      await post('/api/pause', { paused: true }),
      await post('/api/delete', { ids: ['grid'] }),
      await post('/api/reset', { confirm: 'reset' }),
    ]
    expect(replies.map((r) => r.status)).toEqual([200, 200, 200, 200, 200])
    expect(connect).not.toHaveBeenCalled()
    expect(openStore).not.toHaveBeenCalled()
  })
})

describe('host', () => {
  it.each(['localhost', 'LOCALHOST:9000', '127.0.0.1:8080', '[::1]:8080'])(
    'accepts the loopback name %s',
    async (host) => {
      await boot('demo')
      expect((await get('/', { Host: host })).status).toBe(200)
    },
  )

  it.each([
    'rebound.invalid',
    'rebound.invalid:8080',
    'localhost.rebound.invalid',
    '127.0.0.1.rebound.invalid',
    '127.0.0.2',
    '0.0.0.0:8080',
    'user@localhost',
    'localhost:8080@rebound.invalid',
  ])('refuses %s, so that a rebound DNS name reads nothing', async (host) => {
    await boot('standalone')
    for (const path of ['/', '/main.js', '/api/recap?period=week&anchor=', '/api/unknown'])
      expect((await get(path, { Host: host })).status).toBe(403)
    expect((await reset({ Host: host, Origin: `http://${host}` })).status).toBe(403)
  })

  it('refuses a request without one', async () => {
    await boot('demo')
    const socket = dial(portOf(), '127.0.0.1')
    socket.write('GET / HTTP/1.0\r\n\r\n')
    const [data] = (await once(socket, 'data')) as [Buffer]
    expect(data.toString()).toMatch(/^HTTP\/1\.1 403 /)
    socket.destroy()
  })

  it('accepts the proxy of the owner, and only its origin', async () => {
    await boot('standalone', { publicOrigin: 'https://wrapped.example' })
    const Host = 'wrapped.example'
    expect((await get('/', { Host })).status).toBe(200)
    for (const other of ['other.example', 'wrapped.example.invalid', 'wrapped.example:8080'])
      expect((await get('/', { Host: other })).status).toBe(403)
    const status = async (headers: Record<string, string>) => (await reset(headers)).status
    expect(await status({ Host, Origin: 'https://wrapped.example' })).toBe(200)
    // A proxy can also send its own address of the service.
    expect(await status({ Origin: 'https://wrapped.example' })).toBe(200)
    expect(await status({ Host, Origin: 'http://wrapped.example' })).toBe(403)
    expect(await status({ Host, Origin: 'https://wrapped.example.invalid' })).toBe(403)
    expect(await status({ Host, Origin: own() })).toBe(403)
  })
})

describe('origin', () => {
  it('Off-origin mutation fails', async () => {
    await boot('demo')
    expect((await post('/api/reset', {}, 'https://other.invalid')).status).toBe(403)
  })

  it.each([
    ['none', {}],
    ['an opaque one', { Origin: 'null' }],
    ['another scheme', { Origin: 'https://127.0.0.1:PORT' }],
    ['another port', { Origin: 'http://127.0.0.1:1' }],
    ['another loopback name', { Origin: 'http://localhost:PORT' }],
    ['two', { Origin: 'http://127.0.0.1:PORT, https://other.invalid' }],
  ])('refuses a change with %s, and changes nothing', async (_, headers: { Origin?: string }) => {
    await boot('standalone')
    store().setZone('Europe/Brussels')
    const Origin = headers.Origin?.replace('PORT', String(portOf()))
    expect((await reset(Origin ? { Origin } : {})).status).toBe(403)
    expect(store().zone()).toBe('Europe/Brussels')
  })

  it('refuses before it reads the body', async () => {
    await boot('demo')
    const headers = { Origin: 'https://other.invalid', 'Content-Length': '100' }
    expect((await call('/api/reset', { method: 'POST', headers, open: true })).status).toBe(403)
  })

  it.each([undefined, 'text/plain', 'application/x-www-form-urlencoded', 'text/plain; a=json'])(
    'refuses a change of the content type %s',
    async (type) => {
      await boot('demo')
      const headers = { Origin: own(), 'Content-Type': type ?? '' }
      expect((await reset(headers)).status).toBe(415)
    },
  )

  it('accepts JSON with a character set', async () => {
    await boot('demo')
    const type = 'Application/JSON; charset=utf-8'
    expect((await reset({ Origin: own(), 'Content-Type': type })).status).toBe(200)
  })
})

describe('a read from another page', () => {
  const site = (value: string) => ({ 'Sec-Fetch-Site': value })

  it.each(['cross-site', 'same-site'])('that is %s reaches no route', async (value) => {
    await boot('standalone')
    for (const path of ['/api/inventory', '/api/recap?period=week&anchor=', '/api/unknown'])
      expect((await get(path, site(value))).status).toBe(403)
    expect(connect).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
  })

  it('can still be a link to the page', async () => {
    await boot('demo')
    for (const path of ['/', '/main.js'])
      expect((await get(path, site('cross-site'))).status).toBe(200)
  })

  it.each(['same-origin', 'none', undefined])('is not one with %s', async (value) => {
    await boot('demo')
    expect((await get('/api/inventory', value ? site(value) : {})).status).toBe(200)
  })
})

describe('ingress', () => {
  const forwarded = {
    Host: 'ha.example:8123',
    'X-Forwarded-Host': 'ha.example:8123',
    'X-Forwarded-Proto': 'https',
  }
  const Origin = 'https://ha.example:8123'

  it('Direct access is refused, whatever a header claims', async () => {
    await boot('ingress')
    const claims = { 'X-Forwarded-For': '172.30.32.2', 'X-Real-IP': '172.30.32.2' }
    expect((await get('/', claims)).status).toBe(403)
    expect((await get('/api/recap?period=week&anchor=')).status).toBe(403)
    const headers = { ...forwarded, ...claims, Origin, 'Content-Length': '100' }
    expect((await call('/api/reset', { method: 'POST', headers, open: true })).status).toBe(403)
  })

  it.each(['172.30.32.1', '172.30.33.2', '::ffff:172.30.32.20', '::1'])(
    'refuses the address %s',
    async (address) => {
      await boot('ingress')
      from(address)
      expect((await get('/', forwarded)).status).toBe(403)
    },
  )

  it.each(['172.30.32.2', '::ffff:172.30.32.2'])('accepts Supervisor at %s', async (address) => {
    await boot('ingress')
    from(address)
    expect((await get('/', forwarded)).status).toBe(200)
    expect((await reset({ ...forwarded, Origin })).status).toBe(200)
  })

  it.each([
    ['of another page', { Origin: 'https://other.invalid' }],
    ['of another scheme', { Origin: 'http://ha.example:8123' }],
    ['that is missing', {}],
    ['that is opaque', { Origin: 'null' }],
    ['without a forwarded host', { Origin, 'X-Forwarded-Host': '' }],
    ['without a forwarded scheme', { Origin, 'X-Forwarded-Proto': '' }],
    ['with an odd scheme', { Origin: 'null', 'X-Forwarded-Proto': 'odd' }],
  ])('refuses a change from an origin %s', async (_, headers: Record<string, string>) => {
    await boot('ingress')
    from('172.30.32.2')
    expect((await reset({ ...forwarded, ...headers })).status).toBe(403)
  })
})

describe('replies', () => {
  it('serve the files of the page, and nothing else', async () => {
    await boot('demo')
    const types = {
      '/': 'text/html; charset=utf-8',
      '/index.html': 'text/html; charset=utf-8',
      '/main.js': 'text/javascript; charset=utf-8',
      '/style.css': 'text/css; charset=utf-8',
      '/recap.css': 'text/css; charset=utf-8',
    }
    for (const [path, type] of Object.entries(types)) {
      const { status, headers, text } = await get(path)
      expect([status, headers['content-type']]).toEqual([200, type])
      expect(text).toBe(`content of ${path === '/' ? 'index.html' : path.slice(1)}`)
    }
  })

  it.each([
    '/private.txt',
    '/../private.txt',
    '/./main.js',
    '/%2e%2e/private.txt',
    '/..%2fprivate.txt',
    '/..\\private.txt',
    '//main.js',
    '/main.js/',
    '/constructor',
    '/__proto__',
    '/api',
    '/api/',
    '/api/unknown',
  ])('do not know %s', async (path) => {
    await boot('demo')
    expect((await get(path)).status).toBe(404)
  })

  it.each([
    ['OPTIONS', '/api/reset'],
    ['OPTIONS', '/'],
    ['PUT', '/api/reset'],
    ['DELETE', '/api/reset'],
    ['HEAD', '/'],
    ['GET', '/api/reset'],
    ['POST', '/api/recap'],
    ['POST', '/main.js'],
  ])('refuse the method %s of %s', async (method, path) => {
    await boot('demo')
    const headers = { Origin: own(), 'Content-Type': 'application/json' }
    const reply = await call(path, { method, headers })
    expect(reply.status).toBe(405)
    expect(reply.headers.allow).toMatch(/^(GET|POST)$/)
  })

  it.each([
    ['demo', "'none'"],
    ['standalone', "'none'"],
    ['ingress', "'self'"],
  ] as const)('have the security headers in mode %s', async (mode, ancestors) => {
    await boot(mode)
    if (mode === 'ingress') from('172.30.32.2')
    const paths = ['/', '/style.css', '/api/recap?period=week&anchor=', '/api/recap', '/unknown']
    const replies = [
      ...(await Promise.all(paths.map((path) => get(path)))),
      await get('/', { Host: 'rebound.invalid' }),
      await reset({ Origin: 'https://other.invalid' }),
      await call('/', { method: 'OPTIONS', headers: { Origin: 'https://other.invalid' } }),
    ]
    expect(new Set(replies.map((r) => r.status)).size).toBeGreaterThan(3)
    for (const { headers } of replies) {
      expect(headers['content-security-policy']).toBe(
        `default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors ${ancestors}`,
      )
      expect(headers).toMatchObject({
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        'cache-control': 'no-store',
      })
      expect(Object.keys(headers).filter((h) => h.startsWith('access-control'))).toEqual([])
    }
  })
})

describe('body', () => {
  const MIB = 1024 * 1024
  const json = () => ({ Origin: own(), 'Content-Type': 'application/json' })
  const send = (body: string, headers: Record<string, string> = {}) =>
    call('/api/reset', { method: 'POST', headers: { ...json(), ...headers }, body })
  const padded = (size: number) => '{"confirm":"reset"}'.padEnd(size)

  it('has a limit of 1 MiB, also without a declared length', async () => {
    await boot('demo')
    const chunked = { 'Transfer-Encoding': 'chunked' }
    expect((await send(padded(MIB))).status).toBe(200)
    expect((await send(padded(MIB), chunked)).status).toBe(200)
    expect((await send(padded(MIB + 1))).status).toBe(413)
    expect((await send(padded(MIB + 1), chunked)).status).toBe(413)
  })

  it('has a time limit', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await boot('demo')
    const headers = { ...json(), 'Content-Length': '19' }
    const slow = call('/api/reset', { method: 'POST', headers, body: '{"confirm"', open: true })
    await vi.waitUntil(() => vi.getTimerCount() > 0, { interval: 0 })
    vi.advanceTimersByTime(10_000)
    expect((await slow).status).toBe(408)
    expect((await send(padded(19))).status).toBe(200)
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each(['', '{', 'null', '[]', '"reset"', '1'])('refuses %j', async (body) => {
    await boot('demo')
    const reply = await send(body)
    expect(reply.status).toBe(400)
    expect(reply.json).toEqual({ error: 'The request is not a JSON object' })
  })
})

describe('failures', () => {
  const brokenInventory = async () => {
    await boot('standalone')
    vi.mocked(connect).mockRejectedValue(new Error(`Refused ${SECRET} for sensor.private_room`))
    return get('/api/inventory')
  }

  it('Failures contain no token', async () => {
    const reply = await brokenInventory()
    expect(reply.status).toBe(502)
    expect(JSON.stringify(reply)).not.toContain(SECRET)
    expect(reply.json).toEqual({ error: expect.stringMatching(/^Home Assistant/) as string })
  })

  it('are one log line without the token, a name or the query', async () => {
    await brokenInventory()
    vi.spyOn(store(), 'zone').mockImplementation(() => {
      throw new Error(`disk error near ${SECRET}`)
    })
    const reply = await get('/api/recap?period=week&anchor=2026-12-14')
    expect(reply.status).toBe(500)
    expect(JSON.stringify(reply)).not.toMatch(/fixture-secret|disk/)
    const lines = warn.mock.calls.map((line) => line.join(' '))
    expect(lines).toEqual([
      expect.stringMatching(/^GET \/api\/inventory /) as string,
      expect.stringMatching(/^GET \/api\/recap /) as string,
    ])
    expect(lines.join()).not.toMatch(/fixture-secret|private_room|disk|2026-12-14/)
  })

  it('tell a rejected token from an absent home, in the reply and in the log', async () => {
    await boot('standalone')
    const rejected = new WrongToken(`Rejected ${SECRET}`)
    vi.mocked(connect).mockRejectedValueOnce(rejected)
    const replies = [await get('/api/inventory'), await get('/api/inventory')]
    expect(replies.map((r) => r.status)).toEqual([502, 502])
    const [token, absent] = replies.map((r) => (r.json as { error: string }).error)
    expect(token).toMatch(/rejected the access token/)
    expect(absent).not.toMatch(/token/)
    expect(warn.mock.calls).toEqual([
      [`GET /api/inventory failed: ${token}`],
      [`GET /api/inventory failed: ${absent}`],
    ])
    expect(token).not.toContain(SECRET)
  })

  it('of the store during a save are not shown', async () => {
    await boot('standalone')
    vi.spyOn(store(), 'selection').mockImplementation(() => {
      throw new Error(`disk error near ${SECRET}`)
    })
    const reply = await post('/api/selection', { items: [], ids: [] })
    expect(reply.status).toBe(500)
    expect(reply.text).not.toMatch(/fixture-secret|disk/)
  })

  it('of the owner are no log line', async () => {
    await boot('standalone')
    expect((await post('/api/delete', { ids: ['nonsense'] })).status).toBe(400)
    expect(warn).not.toHaveBeenCalled()
  })
})

describe('life', () => {
  const zone = 'Europe/Brussels'
  const file = join(folder, 'life.db')
  afterEach(async () => {
    await stop()
    rmSync(file, { force: true })
  })

  /** A stored selection with one doorbell press in the first week of December 2026. */
  function seed() {
    const db = openStore(file)
    db.setZone(zone)
    db.saveSelection([bell], ['doorbell'])
    db.put({
      metric: 'doorbell',
      date: '2026-12-02',
      mappingVersion: 1,
      numerator: 1,
      denominator: null,
      validSeconds: 86_400,
      expectedSeconds: 86_400,
      quality: 'observed',
    })
    db.close()
  }
  const week = async () => (await get('/api/recap?period=week&anchor=2026-12-02')).json as Recap

  it('answers while the first connection still waits, and when it fails', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: at('2026-12-22T10:00') })
    seed()
    const { promise, reject } = Promise.withResolvers<never>()
    vi.mocked(connect).mockReturnValue(promise)
    await boot('standalone', { database: file })
    await vi.waitFor(() => expect(connect).toHaveBeenCalledWith('http://ha.example:8123', SECRET))
    expect(await week()).toMatchObject({
      status: { state: 'connecting' },
      stories: [{ id: 'doorbell', value: 1 }],
    })
    reject(new Error('offline'))
    await settle()
    expect(await week()).toMatchObject({
      status: { state: 'offline' },
      stories: [{ id: 'doorbell', value: 1 }],
    })
  })

  it('stops accepting, then stops the collector, then closes the store', async () => {
    seed()
    const house = new FakeHouse(new FakeClock('2026-12-22T10:00'), bell)
    vi.mocked(connect).mockImplementation(house.open)
    const server = await boot('standalone', { database: file })
    const db = store()
    await vi.waitFor(() => expect(db.connected).toBe(true))
    const seen: unknown[] = []
    const close = db.close
    db.close = () => {
      seen.push({
        listening: server.listening,
        connected: db.connected,
        watchers: house.watchers.size,
      })
      close()
    }
    await stop()
    expect(seen).toEqual([{ listening: false, connected: null, watchers: 0 }])
    expect(house.connections).toEqual([{ alive: false }])
    // An open file cannot be removed on every system.
    rmSync(file)
    expect(existsSync(file)).toBe(false)
  })

  it('does not wait at the end for a slow request or a slow Home Assistant', async () => {
    seed()
    vi.mocked(connect).mockReturnValue(new Promise(() => {}))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await boot('standalone', { database: file })
    const db = store()
    const slow = get('/api/inventory').catch(() => 'cut off')
    await vi.waitUntil(() => vi.mocked(connect).mock.calls.length === 2, { interval: 0 })
    const stopped = stop()
    vi.advanceTimersByTime(3_000)
    await stopped
    expect(await slow).toBe('cut off')
    expect(() => db.zone()).toThrow()
  })

  it('closes the store when the port is taken, without a connection', async () => {
    await boot('demo')
    const config: Config = {
      mode: 'standalone',
      host: '127.0.0.1',
      port: portOf(),
      assets: folder,
      url: 'http://ha.example:8123',
      token: SECRET,
      database: file,
    }
    seed()
    await expect(createServer(config)).rejects.toThrow('EADDRINUSE')
    expect(() => store().zone()).toThrow()
    expect(connect).not.toHaveBeenCalled()
  })

  it('does not start without the files of the page', async () => {
    const config: Config = {
      mode: 'demo',
      host: '127.0.0.1',
      port: 0,
      assets: join(folder, 'none'),
    }
    await expect(createServer(config)).rejects.toThrow('The folder of the page has no index.html')
  })
})
