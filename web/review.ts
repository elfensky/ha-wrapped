import { isConfirmed, scopeFrom, split } from '../src/catalogue.ts'
import type { Item } from '../src/ha.ts'
import { button, el, type Child } from './dom.ts'
import { footer, hero, missingStories, storyRow } from './parts.ts'
import { answer, choice, describe, inRoom, proceed, question } from './questions.ts'
import {
  answersOf,
  chosenIds,
  edited,
  matchesOf,
  missingItems,
  nameOf,
  roleFor,
  type Wizard,
} from './wizard.ts'

const row = (w: Wizard, item: Item, details: Child[], ...controls: Child[]) =>
  el(
    'div',
    { class: 'tile row', role: 'group', 'aria-label': nameOf(w, item) },
    el('span', {}, el('b', {}, nameOf(w, item)), ...details),
    ...controls,
  )

function skippedRow(w: Wizard, item: Item): HTMLElement {
  const again = () => {
    w.skipped.delete(item)
    item.selected = true
    edited(w)
    proceed(w, item)
  }
  const note = el('small', {}, 'Skipped. No story uses it.')
  return row(w, item, [note], button('Use it again', again))
}

function confirmedRow(w: Wizard, item: Item, assigned: Item, isMissing: boolean): HTMLElement {
  const [kind, scope] = split(assigned.role ?? '')
  const room = scope.slice(1)
  const { area } = item
  const moved = inRoom(kind) && area && scopeFrom(area) !== room ? area : null
  const change = () => {
    w.open.set(item, item.role)
    proceed(w, item)
  }
  const move = () => answer(w, item, { role: roleFor(w, item, kind) })
  // The label of a doorbell or of an appliance cycle is its name.
  const isFixed = item.kind === 'doorbell' || item.kind === 'cycle'
  return row(
    w,
    item,
    [
      el('small', {}, describe(assigned)),
      isMissing && el('strong', {}, 'Missing in Home Assistant'),
      moved &&
        el('p', {}, `Its stories use the room ${room}. Home Assistant places it in ${moved}.`),
    ],
    moved && button(`Use ${moved}`, move, { class: 'choice' }),
    !isFixed && button('Change', change, { id: `change-${w.items.indexOf(item)}` }),
  )
}

/** The rooms that the owner can choose from while typing. */
function roomList(w: Wizard, assigned: Item[]): HTMLElement {
  const scopes = assigned.map((i) => split(i.role ?? '')).filter(([kind]) => inRoom(kind))
  const rooms = new Set([...w.items.map((i) => i.area), ...scopes.map(([, s]) => s.slice(1))])
  return el(
    'datalist',
    { id: 'rooms' },
    ...[...rooms].map((value) => value && el('option', { value })),
  )
}

export function review(w: Wizard): Child[] {
  const { roles, rivals } = answersOf(w)
  const missing = missingItems(w)
  const isOpen = (item: Item) => w.open.has(item) || !isConfirmed(roles.get(item)!)
  const open = [...roles.keys()].filter(isOpen)
  const confirmed = [...roles].flatMap(([item, assigned]) =>
    isOpen(item) ? [] : [confirmedRow(w, item, assigned, missing.has(item))],
  )
  const skipped = w.items.filter((i) => w.skipped.has(i))
  const matches = matchesOf(w)
  const found = matches.filter((m) => m.status !== 'missing')
  const ready = found.filter((m) => m.status === 'ready').length
  return [
    hero(
      'You have the last word.',
      'Confirm the devices and choose your stories. Skip anything you cannot verify.',
      'room',
      'rose',
    ),
    el(
      'div',
      { class: 'body' },
      ...rivals.map((group) => choice(w, group, roles.get(group[0]!)!)),
      ...open.map((item) => question(w, item)),
      ...skipped.map((item) => skippedRow(w, item)),
      roomList(w, [...roles.values()]),
      el(
        'div',
        { class: 'row' },
        el('h2', { id: 'stories', tabindex: -1 }, 'Choose stories'),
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
