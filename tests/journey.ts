// What a person does with a running service. The unit test of the bundle and the smoke test of the
// container share it, so it needs neither Vitest nor a package.
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Recap, Setup } from '../web/api.ts'
import { SENSOR } from './synthetic-home.ts'

/** The stories by family, as the design names the families. */
const families = {
  'room activity': ['presence', 'motionNights'],
  electricity: ['grid', 'gridNight'],
  air: ['air', 'airGap'],
  laundry: ['cycles'],
  doorbell: ['doorbell', 'quiet'],
  pets: ['flap', 'flapNight'],
}
const STORY = 'presence:Office'

/** The text of a reply that must succeed. */
async function send(base: string, path: string, body?: unknown): Promise<string> {
  // Behind ingress the address has a path, and an origin never has one.
  const { origin } = new URL(base)
  const response = await fetch(base + path, {
    // A kept connection would belong to a service that this test stopped since.
    headers: { Connection: 'close', Origin: origin, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
  })
  const text = await response.text()
  assert.equal(response.status, 200, `${path} gave ${response.status}: ${text}`)
  return text
}

const request = async <T>(base: string, path: string, body?: unknown) =>
  JSON.parse(await send(base, path, body)) as T

const daysAgo = (days: number) => Temporal.Now.plainDateISO('UTC').subtract({ days }).toString()

const recapOf = (base: string, period: string, anchor: string) =>
  request<Recap>(base, `/api/recap?period=${period}&anchor=${anchor}`)

/** The page with its files, and a number for each of the six families. */
export async function readDemo(base: string) {
  for (const path of ['/', '/main.js', '/style.css', '/recap.css'])
    assert.ok(await send(base, path), `${path} is empty`)
  // A month that ended, so that each story has days.
  const recap = await recapOf(base, 'month', daysAgo(62))
  assert.equal(recap.demo, true)
  for (const [family, ids] of Object.entries(families))
    for (const id of ids) {
      const story = recap.stories.find((s) => s.id.split(':')[0] === id)
      assert.equal(typeof story?.value, 'number', `${family}: ${id}`)
    }
}

/** Two hours on each day of a week that ended, from the history of the synthetic home. */
export async function readHome(base: string) {
  const recap = await recapOf(base, 'week', daysAgo(7))
  assert.equal(recap.demo, false)
  assert.deepEqual(recap.ids, [STORY])
  assert.deepEqual(
    recap.stories.map((s) => [s.id, s.value, s.unit]),
    [[STORY, 14, 'h']],
  )
}

/** The decade of five years ago, which has at least five years of the stored rooms on any date. */
export async function readDecade(base: string, rooms: number) {
  const { stories } = await recapOf(base, 'decade', daysAgo(5 * 365))
  const told = stories.filter((s) => s.id.startsWith('presence:Room ') && s.value)
  assert.equal(told.length, rooms)
}

/** Selects the sensor and its story, and waits until its history is there. */
export async function connectHome(base: string) {
  const { items, name } = await request<Setup>(base, '/api/inventory')
  assert.equal(name, 'Synthetic home')
  assert.deepEqual(
    items.map((i) => i.id),
    [SENSOR],
  )
  const chosen = items.map((item) => ({ ...item, selected: true }))
  await request(base, '/api/selection', { items: chosen, ids: [STORY] })
  for (let tries = 0; ; tries++) {
    const { status } = await recapOf(base, 'week', daysAgo(7))
    if (status.lastImport) break
    assert.ok(tries < 100, 'The history did not arrive')
    await sleep(100)
  }
  await readHome(base)
}

/** Deletes everything, which also writes a new database file. */
export async function resetHome(base: string) {
  await request(base, '/api/reset', { confirm: 'reset' })
  assert.deepEqual((await recapOf(base, 'week', '')).ids, [])
}
