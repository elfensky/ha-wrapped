// Runs the image as an app of Home Assistant, with a fake Supervisor at the address of the real one.
// It needs Docker, Node, a free port 8080 and the free network 172.30.32.0/23. A computer that runs
// Supervisor already uses this network. No real Home Assistant takes part.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import console from 'node:console'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { INGRESS } from '../tests/fake-supervisor.ts'
import { connectHome, readHome } from '../tests/journey.ts'
import { healthOf, TOKEN } from '../tests/synthetic-home.ts'

const HOST = '127.0.0.1:8080'
const BASE = `http://${HOST}${INGRESS}`
const APP = 'ha-wrapped-smoke-app'
// The app folder names an image that is not published, so this script builds it under that name.
const [, IMAGE] = /^FROM (\S+)$/m.exec(readFileSync('wrapped/Dockerfile', 'utf8'))
const folder = mkdtempSync(join(tmpdir(), 'wrapped-app-'))
const file = join(folder, 'compose.yaml')

/** A service of this test. Root, because of port 80 and of files that only their owner may read. */
const fake = (script, port) => ({
  image: IMAGE,
  pull_policy: 'never',
  init: true,
  user: '0:0',
  command: ['node', `/fake/${script}`],
  healthcheck: { test: ['CMD', ...healthOf(port)] },
  volumes: [`${resolve('tests')}:/fake:ro`],
  networks: ['hassio'],
})

/** Writes the settings of Supervisor that this service depends on, from its docker/app.py and network.py. */
function configure(version) {
  const services = {
    home: fake('synthetic-home.ts', 8123),
    supervisor: {
      ...fake('fake-supervisor.ts', 80),
      environment: {
        SUPERVISOR_VERSION: version,
        HOME_ADDRESS: 'http://home:8123',
        APP_ADDRESS: 'http://app:8080',
      },
      ports: [`${HOST}:80`],
      networks: { hassio: { ipv4_address: '172.30.32.2' } },
    },
    app: {
      image: APP,
      pull_policy: 'never',
      init: true,
      environment: { MODE: 'ingress', SUPERVISOR_TOKEN: TOKEN },
      // Without `nocopy`, Docker gives a new volume the owner of the folder in the image.
      volumes: [{ type: 'volume', source: 'data', target: '/data', volume: { nocopy: true } }],
      depends_on: { supervisor: { condition: 'service_healthy' } },
      networks: ['hassio'],
    },
  }
  const range = { subnet: '172.30.32.0/23', gateway: '172.30.32.1', ip_range: '172.30.33.0/24' }
  const networks = { hassio: { ipam: { config: [range] } } }
  // JSON is YAML.
  writeFileSync(file, JSON.stringify({ services, networks, volumes: { data: {} } }))
}

const docker = (...args) =>
  execFileSync('docker', args, { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' }).trim()
/** The exit code and all output. It also returns when the command fails. */
function outcome(...args) {
  const { status, stdout, stderr } = spawnSync('docker', args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    timeout: 60_000,
  })
  return { status, text: `${stdout}${stderr}` }
}
const project = ['compose', '-p', APP, '-f', file]
const compose = (...args) => docker(...project, ...args)
const start = (...services) =>
  compose('up', '--detach', '--wait', '--wait-timeout', '60', ...services)
const inside = (service, ...command) => compose('exec', '-T', service, ...command)
/** A container for one command. It has no port and starts no other service. */
const once = ['run', '--rm', '--no-deps', '-T', 'app']

/** Stops the app as Supervisor does, and checks its exit code and its whole log. */
function stop() {
  compose('stop', 'app')
  const id = compose('ps', '--all', '--quiet', 'app')
  assert.equal(docker('inspect', '--format', '{{.State.ExitCode}}', id), '0')
  const { status, text } = outcome('logs', id)
  assert.equal(status, 0)
  assert.match(text, /listens on 0\.0\.0\.0:8080 in mode ingress/)
  assert.ok(!text.includes(TOKEN), 'The log shows the token')
}

async function tryRights() {
  // A folder of root, with a file of root and a link to a file outside.
  const prepare = 'stat -c %u:%g /data && touch /data/options.json && ln -s /app/server.mjs /data/x'
  assert.equal(compose(...once, 'sh', '-c', prepare), '0:0')
  start()
  const paths = ['/data', '/data/options.json', '/app/server.mjs']
  const owners = inside('app', 'stat', '-c', '%u:%g', ...paths).split('\n')
  assert.deepEqual(owners, ['1000:1000', '1000:1000', '0:0'])
  // The pattern matches the service, but not the arguments of this command itself.
  const find = "cat $(grep -lszx 'server[.]mjs' /proc/[0-9]*/cmdline | sed 's/cmdline$/status/')"
  const status = inside('app', 'sh', '-c', find)
  assert.match(status, /^Uid:(\t1000){4}$/m)
  assert.match(status, /^Gid:(\t1000){4}$/m)
  assert.match(status, /^Groups:[\t ]*$/m)
  assert.match(status, /^CapEff:\t0+$/m)
  assert.match(status, /^NoNewPrivs:\t1$/m)
  console.log('The service gets its data folder and runs as user 1000 without a right of root.')
}

/** Another container sends what Home Assistant sends. If it succeeds, the recap is gone. */
function tryIntruder() {
  const headers = {
    Origin: `http://${HOST}`,
    'Content-Type': 'application/json',
    'X-Forwarded-For': '172.30.32.2',
    'X-Forwarded-Host': HOST,
    'X-Forwarded-Proto': 'http',
  }
  const init = { method: 'POST', headers, body: JSON.stringify({ confirm: 'reset' }) }
  const send = `fetch('http://app:8080/api/reset', ${JSON.stringify(init)})
    .then(async (reply) => console.log(reply.status, await reply.text()))`
  assert.match(inside('home', 'node', '-e', send), /^403 .*from the sidebar of Home Assistant/)
  console.log('Another container on the same network gets a 403.')
}

async function tryIngress() {
  await connectHome(BASE)
  tryIntruder()
  // From here on, only the volume can hold the recap.
  compose('stop', 'home')
  stop()
  start('app')
  await readHome(BASE)
  stop()
  console.log('The journey works through ingress, and a restart keeps the selection and the recap.')
}

function tryOldSupervisor() {
  configure('2026.10.1')
  start('supervisor')
  const { status, text } = outcome(...project, ...once)
  assert.equal(status, 1, text)
  assert.match(text, /needs Home Assistant Supervisor 2026\.10\.2 or later/)
  assert.doesNotMatch(text, /listens on/)
  assert.ok(!text.includes(TOKEN), 'The log shows the token')
  console.log('The app does not start with Supervisor 2026.10.1.')
}

// This script removes the image at its end, so it may only remove its own.
assert.notEqual(
  outcome('image', 'inspect', IMAGE).status,
  0,
  `This computer already has ${IMAGE}. Remove it first.`,
)
configure('2026.12.4')
try {
  docker('build', '--tag', IMAGE, '.')
  docker('build', '--tag', APP, 'wrapped')
  await tryRights()
  await tryIngress()
  tryOldSupervisor()
} catch (error) {
  // First, because the log is also absent when Docker itself fails.
  console.error(error)
  process.exitCode = 1
  console.error(outcome(...project, 'logs', '--no-color').text)
} finally {
  // Without a check, because an early failure leaves nothing to remove.
  outcome(...project, 'down', '--volumes', '--remove-orphans')
  outcome('image', 'rm', APP, IMAGE)
  rmSync(folder, { recursive: true, force: true })
}
