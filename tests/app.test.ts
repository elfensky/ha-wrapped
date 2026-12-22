import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer, type RequestListener } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { parse } from 'yaml'
import { openStore } from '../src/store.ts'
import { requireAdminRule } from '../src/supervisor.ts'
import { api } from '../web/api.ts'
import { boot, folder, from, own, stop } from './fake-service.ts'
import { INGRESS, startSupervisor } from './fake-supervisor.ts'
import { connectHome, readHome } from './journey.ts'
import { SENSOR, startHome, TOKEN } from './synthetic-home.ts'

const read = (path: string) => readFileSync(path, 'utf8')
const manifest = parse(read('wrapped/config.yaml')) as Record<string, unknown>
const { version } = JSON.parse(read('package.json')) as { version: string }

describe('the manifest', () => {
  it('The app exposes no second network port', () => {
    expect(manifest.ingress).toBe(true)
    expect(manifest.ports).toBeUndefined()
    expect(manifest.ingress_port).toBe(8080)
  })

  it('admits only administrators', () => {
    expect(manifest.panel_admin).toBe(true)
  })

  it('asks for no right that the service does not need', () => {
    expect(Object.keys(manifest).sort()).toEqual([
      'arch',
      'backup',
      'description',
      'environment',
      'homeassistant_api',
      'homeassistant_api_proxy',
      'ingress',
      'ingress_port',
      'name',
      'panel_admin',
      'panel_icon',
      'panel_title',
      'slug',
      'stage',
      'startup',
      'supervisor_api_tcp',
      'url',
      'version',
    ])
  })

  it('keeps the address and the token that the service uses', () => {
    expect(manifest).toMatchObject({
      environment: { MODE: 'ingress' },
      homeassistant_api: true,
      homeassistant_api_proxy: true,
      supervisor_api_tcp: true,
    })
  })

  it('stops the app for a backup, and offers it as an experiment on both architectures', () => {
    expect(manifest).toMatchObject({
      arch: ['amd64', 'aarch64'],
      backup: 'cold',
      stage: 'experimental',
      startup: 'application',
    })
  })

  it('has the version of the service, also in its image', () => {
    expect(manifest.version).toBe(version)
    const dockerfile = read('wrapped/Dockerfile')
    expect(dockerfile.match(/^FROM .*/gm)).toEqual([`FROM ghcr.io/elfensky/ha-wrapped:${version}`])
    expect(dockerfile).not.toMatch(/^(COPY|ADD|ARG|EXPOSE) /m)
  })

  it('is root only to give the data folder to the service', () => {
    const [, command] = /^CMD (\[.*\])$/m.exec(read('wrapped/Dockerfile'))!
    expect(JSON.parse(command!)).toEqual([
      'sh',
      '-c',
      'chown -Rh 1000:1000 /data && ' +
        'exec setpriv --reuid=1000 --regid=1000 --clear-groups --no-new-privs node server.mjs',
    ])
  })
})

it('The repository names its maintainer without a mail address', () => {
  const repository = parse(read('repository.yaml')) as Record<string, unknown>
  expect(Object.keys(repository).sort()).toEqual(['maintainer', 'name', 'url'])
  expect(Object.values(repository).join()).not.toContain('@')
})

describe('the version of Supervisor', () => {
  /** A Supervisor that answers each request in the same way. */
  async function answering(listener: RequestListener) {
    const server = createServer(listener).listen(0, '127.0.0.1')
    await once(server, 'listening')
    onTestFinished(() => {
      server.close()
      server.closeAllConnections()
    })
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  }

  const check = async (version: unknown) => {
    const supervisor = await startSupervisor(
      0,
      { version: version as string, home: '', app: '' },
      '127.0.0.1',
    )
    onTestFinished(supervisor.stop)
    return requireAdminRule(supervisor.base, TOKEN)
  }

  it.each([
    '2026.10.2',
    '2026.10.10',
    '2026.11.0',
    '2026.12.0.dev1201',
    '2026.12.4',
    '2027.1.0',
    '9999.9.9.dev9999',
  ])('is sufficient with %s', async (version) => {
    await expect(check(version)).resolves.toBeUndefined()
  })

  it.each([
    '2026.10.1',
    '2026.10.0',
    '2026.9.10',
    '2025.12.3',
    // A development build has the number of the next release. Some came before the rule.
    '2026.10.2.dev0901',
  ])('is too old with %s', async (version) => {
    await expect(check(version)).rejects.toThrow(/^HA Wrapped needs .* 2026\.10\.2 or later/)
  })

  it.each([
    null,
    undefined,
    20261204,
    '',
    'latest',
    '2026.12',
    'v2026.12.4',
    '2026.12.4 or so',
    '3f2a9c41d07b5e6f8a90b1c2d3e4f5a6b7c8d9e0',
  ])('cannot be read from %s', async (version) => {
    await expect(check(version)).rejects.toThrow(/^Supervisor did not give its version/)
  })

  it.each<[string, RequestListener]>([
    ['refuses', (_, response) => response.writeHead(403).end()],
    [
      'fails, whatever it says',
      (_, response) => response.writeHead(500).end('{"data":{"supervisor":"2026.12.4"}}'),
    ],
    ['sends no JSON', (_, response) => response.end('<h1>2026.12.4</h1>')],
    ['sends no data', (_, response) => response.end('{"result":"ok"}')],
    ['ends the connection', ({ socket }) => socket.destroy()],
  ])('is unknown when Supervisor %s', async (_, listener) => {
    const error = await requireAdminRule(await answering(listener), TOKEN).catch((e: Error) => e)
    expect(error).toBeInstanceOf(Error)
    expect(error!.message).toMatch(/^Supervisor did not give its version[^\n]*$/)
    expect(error!.message).not.toContain(TOKEN)
  })

  it.each<[string, RequestListener]>([
    ['does not answer', () => {}],
    ['does not finish its answer', (_, response) => response.write('{"data":')],
  ])('is unknown when Supervisor %s in time', async (_, listener) => {
    const timeout = AbortSignal.timeout.bind(AbortSignal)
    const limit = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => timeout(50))
    onTestFinished(() => limit.mockRestore())
    await expect(requireAdminRule(await answering(listener), TOKEN)).rejects.toThrow(
      /^Supervisor did not give its version/,
    )
    expect(limit.mock.calls).toEqual([[10_000]])
  })
})

describe('the app behind ingress', () => {
  const database = join(folder, 'app.db')
  afterEach(() => vi.unstubAllGlobals())

  /** The real service in mode ingress, behind a proxy that removes the prefix. */
  async function install() {
    const home = await startHome(0, '127.0.0.1')
    const behind = { version: '2026.12.4', home: `http://127.0.0.1:${home.port}`, app: '' }
    const supervisor = await startSupervisor(0, behind, '127.0.0.1')
    onTestFinished(supervisor.stop)
    const start = async () => {
      await boot('ingress', { url: `${supervisor.base}/core`, token: TOKEN, database })
      from('172.30.32.2')
      behind.app = own()
    }
    await start()
    return { home, start, base: supervisor.base + INGRESS }
  }

  it('finds its files and its API below the prefix', async () => {
    const { home, base } = await install()
    onTestFinished(home.stop)
    // Home Assistant opens the app with a final slash.
    const page = `${base}/`
    const links = [...read('web/index.html').matchAll(/ (?:src|href)="([^"]+)"/g)].map((m) => m[1]!)
    expect(links.sort()).toEqual(['main.js', 'recap.css', 'style.css'])
    expect(await (await fetch(page)).text()).toBe('content of index.html')
    for (const link of links)
      expect(await (await fetch(new URL(link, page))).text()).toBe(`content of ${link}`)

    // A browser resolves the addresses of the client against the page, and adds the origin.
    const { fetch: send } = globalThis
    vi.stubGlobal('fetch', (path: string, init: RequestInit) => {
      const headers = { ...init.headers, Origin: new URL(page).origin }
      return send(new URL(path, page), { ...init, headers })
    })
    expect((await api.inventory()).items.map((item) => item.id)).toEqual([SENSOR])
    expect((await api.recap('week', '')).demo).toBe(false)
    await api.reset()
  })

  it('keeps the selection and the recap after a restart with the same database', async () => {
    const { home, start, base } = await install()
    try {
      await connectHome(base)
    } finally {
      // From here on, only the database can hold the recap.
      await home.stop()
    }
    await stop()
    const selection = () => {
      const store = openStore(database)
      try {
        return store.selection()
      } finally {
        store.close()
      }
    }
    const before = selection()
    expect(before.items).toMatchObject([{ id: SENSOR, area: 'Office', role: expect.any(String) }])

    await start()
    await readHome(base)
    await stop()
    expect(selection()).toEqual(before)
  })
})
