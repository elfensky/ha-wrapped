import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { configFrom, run } from '../src/main.ts'
import { stopServer } from '../src/server.ts'
import { folder, SECRET } from './fake-service.ts'
import { startSupervisor } from './fake-supervisor.ts'
import { TOKEN } from './synthetic-home.ts'

const secret = join(folder, 'token')
const standalone = { MODE: 'standalone', HA_URL: 'http://ha.example:8123', HA_TOKEN_FILE: secret }
const ingress = { MODE: 'ingress', SUPERVISOR_TOKEN: SECRET }

beforeEach(() => writeFileSync(secret, `${SECRET}\n`))

describe('the environment', () => {
  it('gives the demo on loopback by default, also when a token is there', () => {
    const { mode, host, port, ...rest } = configFrom({
      MODE: '',
      HA_URL: '',
      SUPERVISOR_TOKEN: SECRET,
    })
    expect({ mode, host, port }).toEqual({ mode: 'demo', host: '127.0.0.1', port: 8080 })
    expect(JSON.stringify(rest)).not.toContain(SECRET)
  })

  it('gives a standalone home, with the token from the file', () => {
    const more = { HOST: '0.0.0.0', PORT: '9000', ASSETS: folder, DATABASE_FILE: 'home.db' }
    const proxy = { PUBLIC_ORIGIN: 'https://wrapped.example' }
    expect(configFrom({ ...standalone, ...more, ...proxy })).toEqual({
      mode: 'standalone',
      host: '0.0.0.0',
      port: 9000,
      assets: folder,
      url: 'http://ha.example:8123',
      token: SECRET,
      database: 'home.db',
      publicOrigin: 'https://wrapped.example',
    })
    expect(configFrom(standalone)).toMatchObject({ database: '/data/ha-wrapped.db' })
  })

  it('gives an app behind ingress, with the address and the token of Supervisor', () => {
    expect(configFrom({ ...ingress, HA_URL: 'http://other.example' })).toMatchObject({
      mode: 'ingress',
      url: 'http://supervisor/core',
      token: SECRET,
    })
  })

  it.each<[string, Record<string, string | undefined>, RegExp]>([
    ['an unknown mode', { MODE: 'production' }, /^MODE must be/],
    ['a mode of the prototype', { MODE: 'constructor' }, /^MODE must be/],
    ['a port that is no number', { PORT: '80a' }, /^PORT must be/],
    ['a port that is too high', { PORT: '65536' }, /^PORT must be/],
    ['no address', { ...standalone, HA_URL: undefined }, /address must start with http/],
    [
      'an address without a scheme',
      { ...standalone, HA_URL: 'ha.example' },
      /must start with http/,
    ],
    ['no token file', { ...standalone, HA_TOKEN_FILE: undefined }, /^HA_TOKEN_FILE/],
    [
      'an absent token file',
      { ...standalone, HA_TOKEN_FILE: join(folder, 'no') },
      /^HA_TOKEN_FILE/,
    ],
    [
      'only a token variable',
      { ...standalone, HA_TOKEN_FILE: '', HA_TOKEN: SECRET },
      /^HA_TOKEN_FILE/,
    ],
    [
      'the token of Supervisor in standalone mode',
      { ...standalone, HA_TOKEN_FILE: '', SUPERVISOR_TOKEN: SECRET },
      /^HA_TOKEN_FILE/,
    ],
    ['no token of Supervisor', { ...ingress, SUPERVISOR_TOKEN: '' }, /^SUPERVISOR_TOKEN/],
    [
      'a token file behind ingress',
      { ...ingress, SUPERVISOR_TOKEN: '', HA_TOKEN_FILE: secret },
      /^SUP/,
    ],
    ['an origin with a path', { PUBLIC_ORIGIN: 'https://wrapped.example/app' }, /^PUBLIC_ORIGIN/],
    ['an origin without a scheme', { PUBLIC_ORIGIN: 'wrapped.example' }, /^PUBLIC_ORIGIN/],
    ['an origin of another scheme', { PUBLIC_ORIGIN: 'ftp://wrapped.example' }, /^PUBLIC_ORIGIN/],
    ['any origin', { PUBLIC_ORIGIN: '*' }, /^PUBLIC_ORIGIN/],
  ])('is refused with %s', (_, env, message) => {
    expect(() => configFrom(env)).toThrow(message)
  })

  it.each([
    ['is empty', '\n'],
    ['has two lines', `${SECRET}\n${SECRET}\n`],
  ])('is refused when the token file %s, without its content', (_, content) => {
    writeFileSync(secret, content)
    expect(() => configFrom(standalone)).toThrow(/^HA_TOKEN_FILE must name a file with one token$/)
  })
})

describe('the process', () => {
  const lines: string[] = []
  beforeEach(() => {
    lines.length = 0
    const write = (...line: unknown[]) => void lines.push(line.join(' '))
    vi.spyOn(console, 'log').mockImplementation(write)
    vi.spyOn(console, 'error').mockImplementation(write)
  })
  afterEach(() => {
    vi.restoreAllMocks()
    process.exitCode = undefined
  })

  /** Removes the listeners of the test when it ends. */
  function forgetSignals() {
    const before = ['SIGTERM', 'SIGINT'].map((name) => process.listeners(name))
    onTestFinished(() => {
      for (const [i, name] of ['SIGTERM', 'SIGINT'].entries())
        for (const own of process.listeners(name))
          if (!before[i]!.includes(own)) process.removeListener(name, own)
    })
  }

  it('stops once on a signal', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)
    forgetSignals()
    const server = await run({ PORT: '0', ASSETS: folder })
    const close = vi.spyOn(server!, 'close')
    process.emit('SIGTERM')
    process.emit('SIGINT')
    process.emit('SIGTERM')
    await vi.waitFor(() => expect(exit).toHaveBeenCalled())
    expect(exit.mock.calls).toEqual([[0]])
    expect(close).toHaveBeenCalledOnce()
    expect(server!.listening).toBe(false)
    expect(lines).toEqual([expect.stringMatching(/demo/)])
  })

  it('ends with a clear text when it cannot start, and shows no token', async () => {
    expect(await run({ ...standalone, HA_URL: SECRET, ASSETS: folder })).toBeNull()
    expect(process.exitCode).toBe(1)
    expect(lines).toEqual(['The Home Assistant address must start with http:// or https://'])
    rmSync(secret)
    await run({ ...standalone, ASSETS: folder })
    expect(lines[1]).toMatch(/^HA_TOKEN_FILE/)
  })

  describe('as an app', () => {
    const database = join(folder, 'entry.db')
    const app = { ...ingress, SUPERVISOR_TOKEN: TOKEN, PORT: '0', ASSETS: folder }
    async function supervisorOf(version: string) {
      const { base, stop } = await startSupervisor(0, { version, home: '', app: '' }, '127.0.0.1')
      onTestFinished(stop)
      return base
    }

    it('starts with a Supervisor that admits only administrators', async () => {
      forgetSignals()
      const env = { ...app, DATABASE_FILE: ':memory:' }
      const server = await run(env, await supervisorOf('2026.10.2'))
      expect(server?.listening).toBe(true)
      await stopServer(server!)
    })

    it('ends before it opens anything when Supervisor is too old', async () => {
      const env = { ...app, DATABASE_FILE: database }
      expect(await run(env, await supervisorOf('2026.10.1'))).toBeNull()
      expect(process.exitCode).toBe(1)
      expect(lines).toEqual([expect.stringMatching(/^HA Wrapped needs .*2026\.10\.2/)])
      expect(existsSync(database)).toBe(false)
    })
  })
})
