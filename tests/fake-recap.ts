import { beforeEach, vi } from 'vitest'
import { needs, split } from '../src/catalogue.ts'
import type { Fact } from '../src/measure.ts'
import type { Status } from '../src/store.ts'
import { openStore, type Store } from '../src/store.ts'
import { summarize, type Summary } from '../src/stories.ts'
import {
  comparisonFor,
  localDate,
  shiftAnchor,
  windowFor,
  type Period,
  type Window,
} from '../src/time.ts'
import type { Api, Recap } from '../web/api.ts'
import { mountRecap } from '../web/recap.ts'

const ZONE = 'Europe/Brussels'
export const TODAY = '2026-12-20'

const secondsOf = (date: string) =>
  Temporal.PlainDate.from(date).toZonedDateTime(ZONE).hoursInDay * 3600

/** A fully measured day, unless `more` says otherwise. */
export const fact = (metric: string, date: string, numerator: number, more: Partial<Fact> = {}) =>
  ({
    metric,
    date,
    mappingVersion: 1,
    numerator,
    denominator: null,
    validSeconds: secondsOf(date),
    expectedSeconds: secondsOf(date),
    quality: 'observed',
    ...more,
  }) satisfies Fact

/** The dates from `from` to `to`, inclusive. */
export function dates(from: string, to: string): string[] {
  const first = Temporal.PlainDate.from(from)
  const count = first.until(to).days + 1
  return Array.from({ length: count }, (_, days) => first.add({ days }).toString())
}

/** What the fictional home stores. A test can change it. */
export let home: { facts: Fact[]; ids: string[]; status: Status; demo: boolean; today: string }

/** Runs `work` on a real store with the facts and the stories of the home. */
function stored<T>(work: (db: Store) => T): T {
  const db = openStore(':memory:')
  db.setZone(ZONE)
  db.saveSelection([], home.ids)
  db.put(...home.facts)
  const result = work(db)
  db.close()
  return result
}

/** The reply of the service, calculated by its own rules. */
export function reply(period: Period, anchor: string): Recap {
  const { facts, ids, status, demo, today } = home
  const day = anchor || today
  const window = windowFor(day, period, ZONE, today)
  const before = comparisonFor(window)
  const inWindow = (w: Window) => (f: Fact) => {
    const at = Temporal.PlainDate.from(f.date).toZonedDateTime(ZONE).epochMilliseconds
    return at >= w.start && at < w.end
  }
  const removed = stored((db) => db.removed())
  const isShown = (s: Summary) => [...ids, ...removed].includes(s.id.replace(/@\d+$/, ''))
  const from = localDate(window.start, ZONE).toString()
  const current = windowFor(today, period, ZONE, today).start === window.start
  return {
    period,
    from,
    to: window.end > window.start ? localDate(window.end - 1, ZONE).toString() : null,
    today,
    zone: ZONE,
    previous: shiftAnchor(day, period, -1),
    next: current ? null : [shiftAnchor(day, period, 1), today].sort()[0]!,
    demo,
    status,
    ids,
    removed,
    stories: summarize(facts.filter(inWindow(window)), period, window, {
      previous: before ? facts.filter(inWindow(before)) : undefined,
      sources: Object.fromEntries(ids.map((id) => [id, `Sensor of ${split(id)[0]}`])),
      lastImport: '2026-12-20T02:15:00.000Z',
    }).filter(isShown),
  }
}

/** Deletes from the fictional home by the rule of the real store. */
const deleteStored = (ids: string[]) =>
  stored((db) => {
    db.deleteStories(ids)
    home.ids = db.selection().ids
    const all = { start: Date.UTC(2000), end: Date.UTC(2100), zone: ZONE, period: 'day' } as const
    home.facts = db.read(all)
  })

/** A summary without a calculation, for a text or a drawing. */
export const summary = (id: string, more: Partial<Summary> = {}): Summary => ({
  id,
  title: `Title of ${id}`,
  value: 1,
  unit: 'h',
  bins: [{ label: 'Mon', value: 1, complete: true }],
  coverage: 100,
  source: 'A sensor',
  quality: 'observed',
  lastImport: '',
  previous: null,
  previousEstimated: false,
  exact: true,
  ...more,
})

export let root: HTMLElement
export let api: { [K in keyof Api]: ReturnType<typeof vi.fn<Api[K]>> }

export const settle = () => new Promise((resolve) => setTimeout(resolve))

export async function open(change: Partial<typeof home> = {}, setup?: () => void) {
  Object.assign(home, change)
  mountRecap(root, api, setup)
  await settle()
}

beforeEach(() => {
  localStorage.clear()
  document.documentElement.removeAttribute('data-theme')
  root = document.createElement('main')
  root.id = 'app'
  document.body.replaceChildren(root)
  home = {
    facts: [],
    ids: [],
    demo: false,
    today: TODAY,
    status: {
      state: 'collecting',
      lastCheck: '2026-12-20T10:00:00.000Z',
      lastImport: '2026-12-20T02:15:00.000Z',
      earliest: '2024-03-01',
      failedDates: [],
      review: [],
    },
  }
  api = {
    inventory: vi.fn<Api['inventory']>(),
    previewRequest: vi.fn<Api['previewRequest']>(),
    suggest: vi.fn<Api['suggest']>(),
    saveSelection: vi.fn<Api['saveSelection']>(),
    recap: vi.fn<Api['recap']>(async (period, anchor) => structuredClone(reply(period, anchor))),
    pause: vi.fn<Api['pause']>(async (paused) => {
      home.status.state = paused ? 'paused' : 'collecting'
    }),
    deleteStories: vi.fn<Api['deleteStories']>(async (ids) => deleteStored(ids)),
    reset: vi.fn<Api['reset']>(async () => {
      home.ids = []
    }),
  }
})

export const text = (node: Element | null | undefined) =>
  (node?.textContent ?? '').replace(/\s/g, ' ')
export const page = () => text(root)
export function button(name: string): HTMLButtonElement {
  const found = [...root.querySelectorAll('button')].filter((b) => text(b) === name)
  if (found.length !== 1) throw new Error(`${found.length} buttons '${name}' in: ${page()}`)
  return found[0]!
}
export const has = (name: string) =>
  [...root.querySelectorAll('button')].some((b) => text(b) === name)
export const click = (name: string) => button(name).click()
export async function press(name: string) {
  click(name)
  await settle()
}
export const headline = () => text(root.querySelector('h1'))
export const pressed = (group: string) =>
  text(root.querySelector(`[aria-label="${group}"] [aria-pressed=true]`))
export const activeStory = () => pressed('Stories')
export const stories = () => [...root.querySelectorAll('[aria-label=Stories] button')].map(text)
/** The cell beside a row header of the table. */
export function cell(name: string): Element {
  const head = [...root.querySelectorAll('tbody th')].find((th) => text(th) === name)
  if (!head) throw new Error(`No row '${name}' in: ${page()}`)
  return head.nextElementSibling!
}
export const bars = () => [...root.querySelectorAll<SVGElement>('.chart [role=option]')]
export const STORIES = Object.keys(needs)
