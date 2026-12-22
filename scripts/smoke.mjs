// Runs the image as README.md tells: the demo, then a synthetic home with a restart, a backup and a
// restore. It needs Docker, Node and a free port 8080. It touches no other volume or secret.
// Two things differ from README.md. The files come from -f, not from COMPOSE_FILE. The token file has
// mode 644, not the owner 1000 and mode 400, because a change of the owner needs sudo.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import console from 'node:console'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { connectHome, readDecade, readDemo, readHome, resetHome } from '../tests/journey.ts'
import { healthOf, TOKEN } from '../tests/synthetic-home.ts'

const BASE = 'http://127.0.0.1:8080'
const folder = mkdtempSync(join(tmpdir(), 'wrapped-smoke-'))
const token = join(folder, 'token')
const extra = join(folder, 'smoke.yaml')
writeFileSync(token, TOKEN)
chmodSync(token, 0o644)
const fake = {
  build: '.',
  command: ['node', '/fake/synthetic-home.ts'],
  // Without a check, `up --wait` of Compose 2.38 fails. The intervals come from the image.
  healthcheck: { test: ['CMD', ...healthOf(8123)] },
  volumes: ['./tests/synthetic-home.ts:/fake/synthetic-home.ts:ro'],
}
// JSON is YAML.
writeFileSync(extra, JSON.stringify({ services: { fake }, secrets: { ha_token: { file: token } } }))

const docker = (args, input) =>
  execFileSync('docker', args, {
    input,
    env: { ...process.env, HA_URL: 'http://fake:8123', PUBLIC_ORIGIN: '' },
    stdio: [input ? 'pipe' : 'ignore', 'pipe', 'inherit'],
    maxBuffer: 64 * 1024 * 1024,
  })
const composeWith =
  (...files) =>
  (args, input) =>
    docker(
      ['compose', '-p', 'ha-wrapped-smoke', ...files.flatMap((file) => ['-f', file]), ...args],
      input,
    )
const demo = composeWith('compose.yaml')
const home = composeWith('compose.yaml', 'compose.home.yaml', extra)
const start = ['up', '--detach', '--build', '--wait', '--wait-timeout', '60']
const inside = (...command) =>
  demo(['exec', '-T', 'wrapped', ...command])
    .toString()
    .trim()

async function tryDemo() {
  demo(start)
  assert.equal(demo(['port', 'wrapped', '8080']).toString().trim(), '127.0.0.1:8080')
  assert.equal(inside('id', '-u'), '1000')
  assert.deepEqual(inside('ls', '-A', '/app').split('\n').sort(), [
    'index.html',
    'main.js',
    'recap.css',
    'server.mjs',
    'style.css',
  ])
  await readDemo(BASE)
  demo(['down'])
  console.log('The demo tells all six families.')
}

/** Stops the service, and checks that it had the time to close its database. */
function stop() {
  home(['stop', 'wrapped'])
  const id = home(['ps', '--all', '--quiet', 'wrapped']).toString().trim()
  assert.equal(docker(['inspect', '--format', '{{.State.ExitCode}}', id]).toString().trim(), '0')
  assert.ok(!docker(['inspect', id]).includes(TOKEN), 'The container settings show the token')
  // Docker gives the warnings of the service on stderr.
  const { status, stdout, stderr } = spawnSync('docker', ['logs', id], { encoding: 'utf8' })
  assert.equal(status, 0)
  assert.match(stdout, /listens on 0\.0\.0\.0:8080 in mode standalone/)
  assert.ok(!`${stdout}${stderr}`.includes(TOKEN), 'The log shows the token')
}

// The query of a decade sorts and shows each of these stories, because each room is a valid one.
const ROOMS = 47
const fill = `
  const { DatabaseSync } = require('node:sqlite')
  const db = new DatabaseSync('/data/ha-wrapped.db')
  const add = db.prepare("INSERT INTO facts VALUES (?, 1, ?, 3600, NULL, 86400, 86400, 'observed', 0)")
  const today = Temporal.Now.plainDateISO('UTC')
  db.exec('BEGIN')
  for (let days = 1; days <= 3650; days++)
    for (let room = 1; room <= ${ROOMS}; room++)
      add.run('presence:Room ' + room, today.subtract({ days }).toString())
  db.exec('COMMIT')
  db.close()`

// The command of the owner itself, so that the two cannot differ.
const [, restore] =
  /wrapped sh -ec '([^']+)' < backup/.exec(readFileSync('README.md', 'utf8')) ?? []
assert.ok(restore, 'README.md has no command for a restore')

async function tryHome() {
  home(start)
  await connectHome(BASE)
  // From here on, only the volume can hold the recap.
  home(['stop', 'fake'])
  stop()
  home([...start, 'wrapped'])
  await readHome(BASE)
  console.log('A restart keeps the selection and the recap.')

  stop()
  const run = ['run', '--rm', '-T', 'wrapped']
  const backup = home([...run, 'tar', '-C', '/data', '-cf', '-', '.'])
  const stored = () =>
    home([...run, 'sh', '-ec', 'ls -A /data; sha256sum /data/ha-wrapped.db']).toString()
  const before = stored()
  const broken = { half: backup.subarray(0, backup.length / 2), text: 'No archive' }
  for (const [name, archive] of Object.entries(broken)) {
    assert.throws(() => home([...run, 'sh', '-ec', restore], archive), name)
    assert.equal(stored(), before, name)
  }
  home([...start, 'wrapped'])
  await readHome(BASE)
  console.log('A broken backup changes nothing.')

  stop()
  home(['down', '--volumes'])
  home([...run, 'sh', '-ec', restore], backup)
  home([...start, 'wrapped'])
  await readHome(BASE)
  console.log('A restore into a new volume keeps the selection and the recap.')

  stop()
  home([...run, 'node', '-e', fill])
  home([...start, 'wrapped'])
  await readDecade(BASE, ROOMS)
  console.log('A decade of 170,000 stored facts works with a read-only container.')

  await resetHome(BASE)
  stop()
  console.log('A reset works with a read-only container.')
}

try {
  await tryDemo()
  await tryHome()
} catch (error) {
  // First, because the log is also absent when Docker itself fails.
  console.error(error)
  process.exitCode = 1
  console.error(home(['logs', '--no-color']).toString())
} finally {
  home(['down', '--volumes', '--remove-orphans', '--rmi', 'local'])
  rmSync(folder, { recursive: true, force: true })
}
