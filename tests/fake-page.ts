import { beforeEach, vi } from 'vitest'
import type { Match } from '../src/catalogue.ts'
import { previewRequest } from '../src/discovery.ts'
import type { Item, Kind } from '../src/ha.ts'
import { saveSelection } from '../src/setup.ts'
import { openStore, type Selection } from '../src/store.ts'
import type { Api, Setup } from '../web/api.ts'
import { mountSetup } from '../web/setup.ts'

const device = (id: string, kind: Kind, more: Partial<Item> = {}): Item => ({
  id,
  registryId: `reg-${id}`,
  area: null,
  label: `Label of ${id}`,
  kind,
  unit: null,
  role: null,
  selected: false,
  ...more,
})
/** As `prepare` returns a device of an earlier save. */
export const stored = (item: Item, role: string, more: Partial<Item> = {}): Item => ({
  ...item,
  role,
  selected: true,
  ...more,
})

export const meter = device('sensor.meter', 'energy', { unit: 'kWh', label: 'Main meter' })
export const savedMeter = stored(meter, 'grid')
export const air = device('sensor.air', 'co2', { unit: 'ppm', label: 'Desk air', area: 'Office' })
export const roomless = { ...air, area: null }
export const presence = device('binary_sensor.desk', 'presence', { label: 'Chair', area: 'Office' })
export const plug = device('sensor.plug', 'power', { unit: 'W', label: 'Smart plug' })
export const contact = device('binary_sensor.flap', 'contact', { label: 'Little door' })
export const bell = device('event.bell', 'doorbell', { label: 'Front bell' })
export const savedBell = stored(bell, 'doorbell:Front bell')
export const odd = device('sensor.odd', 'other', { label: 'Odd thing', unit: 'ppm' })
export const provider = { id: 'ai_task.fictional', label: 'Fictional model' }
export const secondProvider = { id: 'ai_task.second', label: 'Second model' }

// A new page and a new fake API for each test.
export let root: HTMLElement
export let api: { [K in keyof Api]: ReturnType<typeof vi.fn<Api[K]>> }
/** What the service stores after the last save. */
export let selection: Selection | null
let setup: Setup

export const settle = () => new Promise((resolve) => setTimeout(resolve))

export async function mount(items: Item[], more: Partial<Setup> = {}, done?: () => void) {
  setup = {
    name: 'Fictional home',
    zone: 'Europe/Brussels',
    demo: false,
    mode: 'registry',
    items,
    ids: [],
    providers: [provider],
    status: {
      state: 'idle',
      lastCheck: null,
      lastImport: null,
      earliest: null,
      failedDates: [],
      review: [],
    },
    ...more,
  }
  api.inventory.mockImplementation(async () => structuredClone(setup))
  mountSetup(root, api, done)
  await settle()
}

beforeEach(() => {
  selection = null
  root = document.createElement('main')
  document.body.replaceChildren(root)
  api = {
    inventory: vi.fn<Api['inventory']>(),
    previewRequest: vi.fn<Api['previewRequest']>(async (...args) => previewRequest(...args)),
    suggest: vi.fn<Api['suggest']>(async (approved) => approved.matches),
    saveSelection: vi.fn<Api['saveSelection']>(async (items, ids) => {
      const db = openStore(':memory:')
      db.setZone(setup.zone)
      db.saveSelection(
        setup.items.filter((i) => i.selected),
        setup.ids,
      )
      saveSelection(db, items, ids)
      selection = db.selection()
      db.close()
    }),
    recap: vi.fn<Api['recap']>(),
    pause: vi.fn<Api['pause']>(),
    deleteStories: vi.fn<Api['deleteStories']>(),
    reset: vi.fn<Api['reset']>(),
  }
})

export const words = (node: Element | null | undefined) => node?.textContent ?? ''
export const page = () => words(root)
export const alertText = () => words(root.querySelector('[role=alert]'))
export const buttons = (name: string) =>
  [...root.querySelectorAll('button')].filter((b) => words(b) === name)
export function button(name: string): HTMLButtonElement {
  const [found, second] = buttons(name)
  if (!found || second) throw new Error(`Not one button '${name}' in: ${page()}`)
  return found
}
export const click = (name: string) => button(name).click()
export const labels = (text: string) =>
  [...root.querySelectorAll('label')].filter((l) => words(l).includes(text))
export function field<T extends HTMLInputElement | HTMLSelectElement = HTMLInputElement>(
  text: string,
): T {
  const control = labels(text)[0]?.control
  if (!control) throw new Error(`No field '${text}' in: ${page()}`)
  return control as T
}
export function type(text: string, value: string) {
  const input = field(text)
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}
export function choose(text: string, option: string) {
  const select = field<HTMLSelectElement>(text)
  const found = [...select.options].find((o) => o.text === option)
  if (!found) throw new Error(`No option '${option}'`)
  select.value = found.value
  select.dispatchEvent(new Event('change', { bubbles: true }))
}

export const back = () => click('← Back')
export const toDiscovery = () => click('Discover stories →')
export function toReview() {
  toDiscovery()
  click('Review matches →')
}
export function toPreview() {
  toReview()
  click('Preview week →')
}
/** What the last save received. */
export function saved() {
  const [items, ids] = api.saveSelection.mock.lastCall!
  return { items: items.filter((i) => i.selected), ids }
}
export async function save() {
  click('Preview week →')
  click('Save selection')
  await settle()
  if (!selection) throw new Error(`The service refused the save: ${page()}`)
  return saved()
}

export function turnOn() {
  toDiscovery()
  field('Try AI discovery').click()
  choose('Provider', 'Fictional model')
}
export async function previewed() {
  turnOn()
  click('Review request')
  await settle()
}
export const approve = () => field('I approve').click()
export async function answered(...matches: Match[]) {
  api.suggest.mockResolvedValue(matches)
  await previewed()
  approve()
  click('Send')
  await settle()
}
export const idea = (reason: string, more: Partial<Match> = {}): Match => ({
  id: 'grid',
  status: 'ready',
  aliases: ['energy-1'],
  reason,
  suggested: true,
  ...more,
})
