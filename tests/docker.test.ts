import { execSync, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { connectHome, readDemo, readHome, resetHome } from './journey.ts'
import { healthOf, startHome, TOKEN } from './synthetic-home.ts'

const read = (path: string) => readFileSync(path, 'utf8')
/** The lines without comments. */
const linesOf = (path: string) =>
  read(path)
    .split('\n')
    .filter((line) => /^[^#]/.test(line))

type Service = Record<string, unknown> & {
  ports?: unknown[]
  environment?: Record<string, string>
  volumes?: string[]
}
type Compose = { services: Record<string, Service>; secrets?: Record<string, { file: string }> }

const compose = read('compose.yaml')
const demo = parse(compose) as Compose
const home = parse(read('compose.home.yaml')) as Compose
const dockerfile = read('Dockerfile').replaceAll('\\\n', '')
const lastStage = dockerfile.slice(dockerfile.lastIndexOf('\nFROM '))

describe('compose.yaml', () => {
  it('LAN exposure stays off by default', () => {
    expect(compose).toContain('127.0.0.1:8080:8080')
    expect(demo.services.wrapped!.ports).toEqual(['127.0.0.1:8080:8080'])
    for (const file of [demo, home])
      for (const service of Object.values(file.services)) {
        expect(service).not.toHaveProperty('network_mode')
        for (const port of service.ports ?? []) expect(port).toMatch(/^127\.0\.0\.1:\d+:\d+$/)
      }
  })

  it('starts the demo, without storage or a secret', () => {
    expect(Object.keys(demo)).toEqual(['services'])
    expect(Object.keys(demo.services)).toEqual(['wrapped'])
    for (const key of ['environment', 'env_file', 'volumes', 'secrets', 'image'])
      expect(demo.services.wrapped).not.toHaveProperty(key)
    expect(dockerfile).not.toContain('MODE')
  })

  it('takes away each right that the service does not need', () => {
    expect(demo.services.wrapped).toMatchObject({
      read_only: true,
      cap_drop: ['ALL'],
      security_opt: ['no-new-privileges:true'],
    })
    expect(home.services.wrapped).not.toHaveProperty('privileged')
  })
})

describe('compose.home.yaml', () => {
  const { environment, volumes, secrets } = home.services.wrapped!

  it('gives the token as a file, never as a variable', () => {
    expect(environment).toMatchObject({
      MODE: 'standalone',
      HA_TOKEN_FILE: '/run/secrets/ha_token',
    })
    const names = Object.keys(environment!).filter((name) => /token|secret/i.test(name))
    expect(names).toEqual(['HA_TOKEN_FILE'])
    expect(secrets).toEqual(['ha_token'])
    expect(home.secrets).toEqual({ ha_token: { file: './secrets/ha_token' } })
    expect(read('.gitignore').split('\n')).toEqual(
      expect.arrayContaining(['secrets/', 'data/', 'backup/', '.env']),
    )
  })

  it('keeps the database on a named volume', () => {
    expect(volumes).toEqual(['data:/data'])
    expect(home).toHaveProperty('volumes.data')
  })
})

describe('the image', () => {
  it('has an exact base and a user without rights', () => {
    const external = dockerfile.match(/^FROM .*:.*/gm)
    expect(external).toEqual([
      expect.stringMatching(/^FROM node:26\.\d+\.\d+-slim@sha256:[0-9a-f]{64} AS base$/),
    ])
    expect(lastStage).toMatch(/^USER 1000:1000$/m)
    expect(lastStage).toMatch(/^CMD \["node", "server\.mjs"\]$/m)
  })

  it('takes only the bundle from the build', () => {
    // A clone keeps the file rights of its user, who can be the only one that may read.
    expect(dockerfile).toMatch(/^RUN npm run build && chmod -R a\+rX dist$/m)
    expect(lastStage.match(/^(COPY|ADD) .*/gm)).toEqual(['COPY --from=build /build/dist ./'])
  })

  it('gets no data, secret or history in its build context', () => {
    const [first, ...admitted] = linesOf('.dockerignore')
    // Each other path stays out, so also data, secrets, .env, .git and .superpowers.
    expect(first).toBe('*')
    const copied = [...dockerfile.matchAll(/^COPY (?!--from)(.+) \S+$/gm)].flatMap((m) =>
      m[1]!.split(' '),
    )
    expect(admitted.sort()).toEqual(copied.map((path) => `!${path}`).sort())
    for (const path of copied) expect(path).toMatch(/^(src|web|scripts\/build\.mjs|[\w-]+\.json)$/)
  })
})

describe('the workflow', () => {
  const workflow = read('.github/workflows/ci.yml')

  it('uses each action by a full commit and can only read', () => {
    const uses = workflow.match(/uses:.*/g)!
    expect(uses.length).toBeGreaterThan(0)
    for (const line of uses) expect(line).toMatch(/^uses: [\w-]+\/[\w-]+@[0-9a-f]{40} # v\d+\.\d+/)
    const { permissions, jobs } = parse(workflow) as {
      permissions: unknown
      jobs: Record<string, Record<string, unknown>>
    }
    expect(permissions).toEqual({ contents: 'read' })
    for (const job of Object.values(jobs)) {
      expect(job).not.toHaveProperty('permissions')
      expect(job['timeout-minutes']).toBeLessThanOrEqual(20)
    }
  })

  it('publishes nothing', () => {
    expect(workflow).not.toMatch(/push:\s*true|docker (compose )?push|docker login|npm publish/)
    expect(workflow).not.toContain('secrets.')
  })
})

describe('the bundle', () => {
  const folder = mkdtempSync(join(tmpdir(), 'wrapped-bundle-'))
  const dist = join(folder, 'dist')
  const secret = join(folder, 'token')
  const running = new Set<ChildProcess>()

  beforeAll(() => {
    execSync(`npm run build -- "${dist}"`, { stdio: 'pipe' })
    writeFileSync(secret, TOKEN)
  }, 60_000)
  afterEach(() => Promise.all([...running].map((child) => stop(child))))
  afterAll(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5 }))

  async function freePort() {
    const server = createServer().listen(0, '127.0.0.1')
    await once(server, 'listening')
    const { port } = server.address() as AddressInfo
    server.close()
    await once(server, 'close')
    return port
  }

  /** Starts the bundle like the container does, without the variables of this process. */
  async function serve(env: Record<string, string> = {}) {
    const port = String(await freePort())
    const { PATH, SystemRoot } = process.env
    const child = spawn(process.execPath, ['server.mjs'], {
      cwd: dist,
      env: { PATH, SystemRoot, ...env, PORT: port },
    })
    running.add(child)
    let log = ''
    const { promise, resolve, reject } = Promise.withResolvers<void>()
    const add = (chunk: Buffer) => {
      log += chunk
      if (log.includes('listens on')) resolve()
    }
    child.stdout.on('data', add)
    child.stderr.on('data', add)
    child.on('exit', () => reject(new Error(`The bundle ended: ${log}`)))
    await promise
    return { child, port, base: `http://127.0.0.1:${port}`, log: () => log }
  }

  /** Windows has no signals, so there this ends the process at once, like a crash. */
  async function stop(child: ChildProcess) {
    running.delete(child)
    if (child.exitCode !== null || child.signalCode !== null) return
    const exit = once(child, 'exit')
    child.kill('SIGTERM')
    const [code] = await exit
    if (process.platform !== 'win32') expect(code).toBe(0)
  }

  const check = /^HEALTHCHECK .*? CMD (\[.*\])$/m.exec(dockerfile)
  async function health(port: string, command = JSON.parse(check![1]!) as string[]) {
    const [, ...args] = command
    const child = spawn(process.execPath, args, { env: { ...process.env, PORT: port } })
    const [code] = await once(child, 'exit')
    return code as number
  }

  it('has only the service and the files of the page', () => {
    expect(readdirSync(dist).sort()).toEqual(
      ['index.html', 'main.js', 'recap.css', 'server.mjs', 'style.css'].sort(),
    )
  })

  it('tells all six families of the demo, and stops', async () => {
    const { child, port, base } = await serve()
    await readDemo(base)
    expect(await health(port)).toBe(0)
    await stop(child)
    expect(await health(port)).toBe(1)
  })

  it('counts as healthy behind ingress, where a local request is refused', async () => {
    const database = join(folder, 'ingress.db')
    const env = { MODE: 'ingress', SUPERVISOR_TOKEN: TOKEN, DATABASE_FILE: database }
    const { port, base } = await serve(env)
    expect((await fetch(base)).status).toBe(403)
    expect(await health(port)).toBe(0)
  })

  it('can wait for the synthetic home, which refuses a request without the token', async () => {
    const { port, stop } = await startHome(0, '127.0.0.1')
    expect((await fetch(`http://127.0.0.1:${port}`)).status).toBe(401)
    expect(await health('', healthOf(port))).toBe(0)
    await stop()
    expect(await health('', healthOf(port))).toBe(1)
  })

  it('keeps the selection and the recap after a restart and after a restore', async () => {
    const synthetic = await startHome(0, '127.0.0.1')
    const [data, backup, restored] = ['data', 'backup', 'restored'].map((n) => join(folder, n))
    mkdirSync(data!)
    const envWith = (place: string) => ({
      MODE: 'standalone',
      HA_URL: `http://127.0.0.1:${synthetic.port}`,
      HA_TOKEN_FILE: secret,
      DATABASE_FILE: join(place, 'ha-wrapped.db'),
    })
    const first = await serve(envWith(data!))
    try {
      await connectHome(first.base)
    } finally {
      // From here on, only the file can hold the recap.
      await synthetic.stop()
    }
    await stop(first.child)

    const second = await serve(envWith(data!))
    await readHome(second.base)
    await stop(second.child)

    cpSync(data!, backup!, { recursive: true })
    rmSync(data!, { recursive: true, maxRetries: 5 })
    cpSync(backup!, restored!, { recursive: true })
    const third = await serve(envWith(restored!))
    await readHome(third.base)
    await resetHome(third.base)
    for (const { log } of [first, second, third]) expect(log()).not.toContain(TOKEN)
  }, 30_000)
})
