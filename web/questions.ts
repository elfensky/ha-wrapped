import { fittingKinds, isConfirmed, scopeFrom, split } from '../src/catalogue.ts'
import type { Item } from '../src/ha.ts'
import { detailsOf } from './devices.ts'
import { button, el, type Child } from './dom.ts'
import { edited, measureOf, nameOf, roleFor, type Wizard } from './wizard.ts'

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

export const inRoom = (kind: string) => kind === 'presence' || kind === 'motion' || kind === 'co2'

/** What the owner confirmed, in words. */
export function describe({ role, profile }: Item): string {
  const [kind, scope] = split(role ?? '')
  const name = scope.slice(1)
  const power = profile
    ? `, starts above ${profile.startWatts} W, idle below ${profile.idleWatts} W`
    : ''
  return `${measurements[kind] ?? 'Not confirmed'}${name && `: ${name}`}${kind === 'plug' ? power : ''}`
}

type Control = HTMLInputElement | HTMLSelectElement
type Problem = { text: string; field: Control }

/**
 * Draws the step again. The focus goes to the open question of this device, then to a choice that
 * includes it, or else to the next question.
 */
export function proceed(w: Wizard, item: Item): void {
  w.refresh()
  const at = w.items.indexOf(item)
  const open = [...document.querySelectorAll<HTMLElement>('.question')]
  const items = (node: HTMLElement) => node.dataset.items!.split(' ').map(Number)
  const own = open.filter((node) => items(node).includes(at))
  const later = open.find((node) => items(node)[0]! > at)
  const next =
    own.find((node) => items(node).length === 1) ??
    own[0] ??
    later ??
    open[0] ??
    document.getElementById('stories')
  next?.focus()
}

/** Accepts an answer that the catalogue confirms. Returns whether it did. */
export function answer(w: Wizard, item: Item, change: Partial<Item>): boolean {
  if (!isConfirmed({ ...item, ...change })) return false
  Object.assign(item, change)
  w.open.delete(item)
  w.drafts.delete(item)
  edited(w)
  proceed(w, item)
  w.say(`${item.label}. ${describe(item)}`)
  return true
}

/** Deselects devices, so that only their own stories are left out. */
function skip(w: Wizard, ...items: Item[]) {
  for (const item of items) {
    item.selected = false
    w.skipped.add(item)
  }
  edited(w)
}

/** Keeps what the owner did not submit in the wizard state, so that no other step loses it. */
function draft<T extends Control>(w: Wizard, item: Item, name: string, control: T): T {
  const accepted = control.value
  control.value = w.drafts.get(item)?.get(name) ?? accepted
  const note = () => {
    const own = w.drafts.get(item) ?? new Map<string, string>()
    if (control.value === accepted) own.delete(name)
    else own.set(name, control.value)
    if (own.size) w.drafts.set(item, own)
    else w.drafts.delete(item)
  }
  control.addEventListener('input', note)
  control.addEventListener('change', note)
  return control
}

function form(id: string, label: string, submit: () => Problem | null, ...fields: Child[]) {
  const problem = el('p', { id: `${id}-problem`, role: 'alert', class: 'problem' })
  const act = (event: Event) => {
    event.preventDefault()
    for (const field of node.querySelectorAll('[aria-invalid]')) {
      field.removeAttribute('aria-invalid')
      field.removeAttribute('aria-describedby')
    }
    const found = submit()
    problem.textContent = found?.text ?? ''
    found?.field.setAttribute('aria-invalid', 'true')
    found?.field.setAttribute('aria-describedby', problem.id)
    found?.field.focus()
  }
  const go = el('button', { type: 'submit', class: 'choice' }, label)
  const node = el('form', { class: 'fields', submit: act }, ...fields, go, problem)
  return node
}

function roomForm(w: Wizard, item: Item, kind: string, id: string): HTMLElement {
  const [, scope] = split(item.role ?? '')
  const value = scope.slice(1) || item.area
  const room = draft(w, item, 'room', el('input', { id, list: 'rooms', value }))
  const submit = () => {
    const area = room.value.trim() || null
    return answer(w, item, { area, role: roleFor(w, item, kind, area) })
      ? null
      : { text: 'Name the room first.', field: room }
  }
  const label = el('label', {}, `Room of ${nameOf(w, item)}`, room)
  return form(id, 'Use this room', submit, label)
}

function plugForm(w: Wizard, item: Item, id: string): Child[] {
  const [, scope] = split(item.role ?? '')
  const name = draft(w, item, 'name', el('input', { id, value: scope.slice(1) }))
  const watts = (key: string, value?: number) => {
    const props = { id: `${id}-${key}`, type: 'number', min: 0, step: 'any', value }
    return draft(w, item, key, el('input', props))
  }
  const start = watts('start', item.profile?.startWatts)
  const idle = watts('idle', item.profile?.idleWatts)
  const submit = () => {
    const profile = { startWatts: start.valueAsNumber, idleWatts: idle.valueAsNumber }
    if (answer(w, item, { role: `plug:${scopeFrom(name.value)}`, profile })) return null
    if (!name.value.trim()) return { text: 'Give the appliance a name.', field: name }
    return profile.idleWatts > 0
      ? { text: 'Give a start power that is not below the idle power.', field: start }
      : { text: 'Give an idle power above 0 W.', field: idle }
  }
  const field = (text: string, input: HTMLInputElement) => el('label', {}, text, input)
  const about =
    'A run starts after 2 minutes above the start power. It ends after 5 minutes below the idle power.'
  const fields = [
    field('Name of the appliance', name),
    field('Start power in W', start),
    field('Idle power in W', idle),
  ]
  return [el('p', {}, about), form(id, 'Use this appliance', submit, ...fields)]
}

function measureForm(w: Wizard, item: Item, kind: string, id: string): HTMLElement {
  const kinds = fittingKinds(item)
  if (!kinds.length) return el('p', {}, 'This device fits no story.')
  const options = kinds.map((k) =>
    el('option', { value: k, selected: k === kind }, measurements[k]),
  )
  const none = el('option', { value: '' }, 'Choose a measurement')
  const select = draft(w, item, 'measure', el('select', { id }, none, ...options))
  const submit = () => {
    if (!select.value) return { text: 'Choose a measurement first.', field: select }
    // The other drafts belong to the question of the earlier measurement.
    if (select.value !== kind) w.drafts.delete(item)
    const role = roleFor(w, item, select.value)
    if (answer(w, item, { role })) return null
    // The room or the name of the appliance is still open.
    item.role = role
    edited(w)
    proceed(w, item)
    return null
  }
  const label = el('label', {}, `What does ${nameOf(w, item)} measure?`, select)
  return form(id, 'Use this measurement', submit, label)
}

function yesNo(w: Wizard, item: Item, kind: string): Child[] {
  const [text, label] =
    kind === 'grid'
      ? [
          'Does this meter measure the import from the grid, and not solar export or one appliance?',
          'Yes, grid import',
        ]
      : ['Is this contact on a pet flap?', 'Yes, a pet flap']
  const no = () => {
    item.role = null
    skip(w, item)
    proceed(w, item)
  }
  return [
    el('p', {}, text),
    button(label, () => answer(w, item, { role: kind }), { class: 'choice' }),
    button('No', no, { class: 'choice' }),
  ]
}

const group = (w: Wizard, items: Item[], name: string, ...children: Child[]) =>
  el(
    'div',
    {
      class: 'box question',
      role: 'group',
      'aria-label': name,
      'data-items': items.map((item) => w.items.indexOf(item)).join(' '),
      tabindex: -1,
    },
    el('b', {}, name),
    ...children,
  )

/** The control that resolves the open question of a device. */
export function question(w: Wizard, item: Item): HTMLElement {
  const i = w.items.indexOf(item)
  const kind = measureOf(item)
  const isAsked = kind === 'grid' || kind === 'flap'
  const leave = () => {
    skip(w, item)
    proceed(w, item)
  }
  const cancel = () => {
    const role = w.open.get(item)
    if (item.role !== role) edited(w)
    item.role = role
    w.open.delete(item)
    w.drafts.delete(item)
    // The button 'Change' has the same id, so it gets the focus.
    w.refresh()
  }
  return group(
    w,
    [item],
    nameOf(w, item),
    el('small', {}, detailsOf(item)),
    !!item.role && !kind && el('p', {}, 'This device no longer fits its role. Choose again.'),
    (item.kind === 'other' || !kind) && measureForm(w, item, kind, `measure-${i}`),
    ...(isAsked ? yesNo(w, item, kind) : []),
    ...(kind === 'plug' ? plugForm(w, item, `plug-${i}`) : []),
    inRoom(kind) && roomForm(w, item, kind, `room-${i}`),
    !isAsked && button('Skip this device', leave, { class: 'choice' }),
    w.open.has(item) && button('Cancel', cancel, { class: 'choice', id: `change-${i}` }),
  )
}

/** Devices with one role. A story can read only one of them. */
export function choice(w: Wizard, items: Item[], assigned: Item): HTMLElement {
  const use = (item: Item) => {
    skip(w, ...items.filter((i) => i !== item))
    proceed(w, item)
  }
  return group(
    w,
    items,
    'Choose one device',
    el('p', {}, `These devices have the same role. ${describe(assigned)}`),
    ...items.map((item) =>
      el(
        'div',
        { class: 'tile' },
        button(`Use ${nameOf(w, item)}`, () => use(item), { class: 'choice' }),
        el('small', {}, detailsOf(item)),
      ),
    ),
  )
}
