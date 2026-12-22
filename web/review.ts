import { assignRoles, fittingKinds, isConfirmed, scopeFrom, split } from '../src/catalogue.ts'
import type { Item } from '../src/ha.ts'
import { detailsOf } from './devices.ts'
import { button, el, type Child } from './dom.ts'
import { footer, hero, missingStories, storyRow } from './parts.ts'
import {
  chosenIds,
  edited,
  matchesOf,
  measureOf,
  missingItems,
  roleFor,
  selectedItems,
  type Wizard,
} from './wizard.ts'

const measurements: Record<string, string> = {
  presence: 'Presence in a room',
  motion: 'Motion in a room',
  co2: 'CO₂ in a room',
  grid: 'Electricity import from the grid',
  plug: 'Power of one appliance',
  cycle: 'Cycle of an appliance',
  doorbell: 'Doorbell presses',
  flap: 'Openings of a pet flap',
}

const inRoom = (kind: string) => kind === 'presence' || kind === 'motion' || kind === 'co2'

/** What the owner confirmed, in words. */
function describe({ role, profile }: Item): string {
  const [kind, scope] = split(role ?? '')
  const name = scope.slice(1)
  const power = profile
    ? `, starts above ${profile.startWatts} W, idle below ${profile.idleWatts} W`
    : ''
  return `${measurements[kind] ?? 'Not confirmed'}${name && `: ${name}`}${kind === 'plug' ? power : ''}`
}

/** Accepts the answer, or returns the problem when the catalogue does not confirm it. */
function answer(w: Wizard, item: Item, change: Partial<Item>, problem: string): string {
  if (!isConfirmed({ ...item, ...change })) return problem
  Object.assign(item, change)
  settle(w, item)
  w.say(`${item.label}. ${describe(item)}`)
  return ''
}

function settle(w: Wizard, item: Item) {
  w.open.delete(item)
  edited(w)
  w.refresh()
}

function skip(w: Wizard, ...items: Item[]) {
  for (const item of items) {
    item.selected = false
    w.skipped.add(item)
  }
  edited(w)
  w.refresh()
}

function form(label: string, submit: () => string, ...fields: Child[]): HTMLFormElement {
  const problem = el('p', { role: 'alert', class: 'problem' })
  const act = (event: Event) => {
    event.preventDefault()
    problem.textContent = submit()
  }
  const go = el('button', { type: 'submit', class: 'choice' }, label)
  return el('form', { class: 'fields', submit: act }, ...fields, go, problem)
}

function roomForm(w: Wizard, item: Item, kind: string, id: string): HTMLElement {
  const [, scope] = split(item.role ?? '')
  const room = el('input', { id, list: 'rooms', value: scope.slice(1) || item.area })
  const submit = () => {
    const area = room.value.trim() || null
    return answer(w, item, { area, role: roleFor(w, item, kind, area) }, 'Name the room first.')
  }
  return form('Use this room', submit, el('label', {}, `Room of ${item.label}`, room))
}

function plugForm(w: Wizard, item: Item, id: string): Child[] {
  const [, scope] = split(item.role ?? '')
  const name = el('input', { id, value: scope.slice(1) })
  const watts = (key: string, value?: number) =>
    el('input', { id: `${id}-${key}`, type: 'number', min: 0, step: 'any', value })
  const start = watts('start', item.profile?.startWatts)
  const idle = watts('idle', item.profile?.idleWatts)
  const submit = () => {
    const profile = { startWatts: start.valueAsNumber, idleWatts: idle.valueAsNumber }
    return answer(
      w,
      item,
      { role: `plug:${scopeFrom(name.value)}`, profile },
      'Give a name, an idle power above 0 W, and a start power that is not below the idle power.',
    )
  }
  const field = (text: string, input: HTMLInputElement) => el('label', {}, text, input)
  const about =
    'A run starts after 2 minutes above the start power. It ends after 5 minutes below the idle power.'
  const fields = [
    field('Name of the appliance', name),
    field('Start power in W', start),
    field('Idle power in W', idle),
  ]
  return [el('p', {}, about), form('Use this appliance', submit, ...fields)]
}

function measureForm(w: Wizard, item: Item, kind: string, id: string): HTMLElement | null {
  const kinds = fittingKinds(item)
  if (!kinds.length) return el('p', {}, 'This device fits no story.')
  const select = el(
    'select',
    { id },
    el('option', { value: '' }, 'Choose a measurement'),
    ...kinds.map((k) => el('option', { value: k, selected: k === kind }, measurements[k])),
  )
  const submit = () => {
    if (!select.value) return 'Choose a measurement first.'
    item.role = roleFor(w, item, select.value)
    // An open device keeps its question until the owner names the room or the appliance.
    settle(w, item)
    return ''
  }
  return form(
    'Use this measurement',
    submit,
    el('label', {}, `What does ${item.label} measure?`, select),
  )
}

/** The control that resolves the open question of a device. */
function question(w: Wizard, item: Item): HTMLElement {
  const i = w.items.indexOf(item)
  const kind = measureOf(item)
  const yes = (text: string, label: string): Child[] => [
    el('p', {}, text),
    button(label, () => answer(w, item, { role: kind }, ''), {
      class: 'choice',
      id: `answer-${i}`,
    }),
  ]
  const asked = kind === 'grid' || kind === 'flap'
  const no = () => {
    item.role = null
    skip(w, item)
  }
  return el(
    'div',
    { class: 'box' },
    el('b', {}, item.label),
    el('small', {}, detailsOf(item)),
    !!item.role && !kind && el('p', {}, 'This device no longer fits its role. Choose again.'),
    (item.kind === 'other' || !kind) && measureForm(w, item, kind, `measure-${i}`),
    ...(kind === 'grid'
      ? yes(
          'Does this meter measure the import from the grid, and not solar export or one appliance?',
          'Yes, grid import',
        )
      : []),
    ...(kind === 'flap' ? yes('Is this contact on a pet flap?', 'Yes, a pet flap') : []),
    ...(kind === 'plug' ? plugForm(w, item, `answer-${i}`) : []),
    inRoom(kind) && roomForm(w, item, kind, `answer-${i}`),
    asked
      ? button('No', no, { class: 'choice', id: `skip-${i}` })
      : button('Skip this device', () => skip(w, item), { id: `skip-${i}` }),
  )
}

function skippedRow(w: Wizard, item: Item): HTMLElement {
  const again = () => {
    w.skipped.delete(item)
    item.selected = true
    edited(w)
    w.refresh()
  }
  return el(
    'div',
    { class: 'tile row' },
    el('span', {}, el('b', {}, item.label), el('small', {}, 'Skipped. No story uses it.')),
    button('Use it again', again, { id: `skip-${w.items.indexOf(item)}` }),
  )
}

/** Selected devices with one role. A story can read only one of them. */
function rivals(w: Wizard, assigned: Item[]): HTMLElement[] {
  const items = selectedItems(w)
  const groups = Map.groupBy(items, (_, i) => assigned[i]!.role ?? '')
  return [...groups].flatMap(([role, group]) =>
    role && group.length > 1
      ? [
          el(
            'div',
            { class: 'box' },
            el('b', {}, 'Choose one device'),
            el('p', {}, `These devices have the same role. ${describe({ ...group[0]!, role })}`),
            ...group.map((item) =>
              el(
                'div',
                { class: 'tile' },
                button(`Use ${item.label}`, () => skip(w, ...group.filter((i) => i !== item)), {
                  class: 'choice',
                }),
                el('small', {}, detailsOf(item)),
              ),
            ),
          ),
        ]
      : [],
  )
}

function confirmedRow(w: Wizard, item: Item, assigned: Item, isMissing: boolean): HTMLElement {
  const i = w.items.indexOf(item)
  const [kind, scope] = split(assigned.role ?? '')
  const room = scope.slice(1)
  const { area } = item
  const moved = inRoom(kind) && area && scopeFrom(area) !== room ? area : null
  const change = () => {
    w.open.add(item)
    w.refresh()
  }
  const move = () => answer(w, item, { role: roleFor(w, item, kind) }, '')
  // The label of a doorbell or of an appliance cycle is its name.
  const isFixed = item.kind === 'doorbell' || item.kind === 'cycle'
  return el(
    'div',
    { class: 'tile row' },
    el(
      'span',
      {},
      el('b', {}, item.label),
      el('small', {}, describe(assigned)),
      isMissing && el('strong', {}, 'Missing in Home Assistant'),
      moved &&
        el('p', {}, `Its stories use the room ${room}. Home Assistant places it in ${moved}.`),
    ),
    moved && button(`Use ${moved}`, move, { class: 'choice' }),
    !isFixed && button('Change', change, { id: `answer-${i}` }),
  )
}

export function review(w: Wizard): Child[] {
  const items = selectedItems(w)
  const assigned = assignRoles(items)
  const missing = missingItems(w)
  const isOpen = (item: Item, i: number) => w.open.has(item) || !isConfirmed(assigned[i]!)
  const open = items.filter(isOpen)
  const confirmed = items.flatMap((item, i) =>
    isOpen(item, i) ? [] : [confirmedRow(w, item, assigned[i]!, missing.has(item))],
  )
  const skipped = w.items.filter((i) => w.skipped.has(i))
  const matches = matchesOf(w)
  const found = matches.filter((m) => m.status !== 'missing')
  const ready = found.filter((m) => m.status === 'ready').length
  const rooms = [
    ...w.items.map((i) => i.area),
    ...assigned
      .filter((i) => inRoom(split(i.role ?? '')[0]))
      .map((i) => split(i.role!)[1].slice(1)),
  ]
  return [
    hero(
      'You have the last word.',
      'Confirm the devices and choose your stories. Skip anything you cannot verify.',
      'rose',
    ),
    el(
      'div',
      { class: 'body' },
      ...rivals(w, assigned),
      ...open.map((item) => question(w, item)),
      ...skipped.map((item) => skippedRow(w, item)),
      el(
        'datalist',
        { id: 'rooms' },
        ...[...new Set(rooms)].map((value) => value && el('option', { value })),
      ),
      el(
        'div',
        { class: 'row' },
        el('h2', { tabindex: -1 }, 'Choose stories'),
        el('span', { class: 'tag' }, `${chosenIds(w).length} of ${ready} selected`),
      ),
      ...found.map((m) => storyRow(w, m, m.status === 'confirm' && el('small', {}, m.reason))),
      missingStories(w, matches),
      confirmed.length > 0 && el('h2', {}, 'Confirmed devices'),
      ...confirmed,
    ),
    footer(
      w,
      button('Preview week →', () => w.go(3), { class: 'primary' }),
    ),
  ]
}
