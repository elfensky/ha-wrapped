import { needs, split, type Match } from '../src/catalogue.ts'
import { button, el, type Child } from './dom.ts'
import { titleOf } from './samples.ts'
import { scene, type Scene } from './scenes.ts'
import { sourcesOf, type Wizard } from './wizard.ts'

export const hero = (title: string, text: string, drawing: Scene, color = '') =>
  el(
    'div',
    { class: `hero ${color}` },
    el('div', {}, el('h1', { tabindex: -1 }, title), el('p', {}, text)),
    scene(drawing),
  )

export const box = (title: string, ...children: Child[]) =>
  el('div', { class: 'box' }, el('b', {}, title), ...children)

export const alertBox = (message: string, ...children: Child[]) =>
  el(
    'div',
    { class: 'box problem', role: 'alert', tabindex: -1 },
    el('p', {}, message),
    ...children,
  )

export function checkbox(
  checked: boolean,
  change: (checked: boolean) => void,
  id: string,
  title: string,
  ...details: Child[]
): HTMLLabelElement {
  const input = el('input', {
    type: 'checkbox',
    id,
    checked,
    change: () => change(input.checked),
  })
  return el('label', { class: 'tile' }, input, el('span', {}, el('b', {}, title), ...details))
}

/** Back, and the main action of the step. */
export const footer = (w: Wizard, next: HTMLButtonElement) =>
  el(
    'footer',
    {},
    w.step
      ? button('← Back', () => w.go(w.step - 1), { disabled: w.saving })
      : button('Reset selection', w.reset),
    next,
  )

export const showsOf = (id: string) => needs[split(id)[0]]!.shows

/** A found story. Only a ready one has a checkbox, and only the owner checks it. */
export function storyRow(w: Wizard, match: Match, ...details: Child[]): HTMLElement {
  const { id, status } = match
  const facts = el('small', {}, `${sourcesOf(w, match)} · ${showsOf(id)}`)
  if (status !== 'ready')
    return el(
      'div',
      { class: 'tile' },
      el('b', {}, titleOf(id)),
      ' ',
      el('span', { class: 'tag open' }, 'Needs an answer'),
      facts,
      ...details,
    )
  const choose = (checked: boolean) => {
    if (checked) w.ids.add(id)
    else w.ids.delete(id)
    w.refresh()
  }
  return checkbox(w.ids.has(id), choose, `story-${id}`, titleOf(id), facts, ...details)
}

const missingList = (matches: Match[]) =>
  el(
    'ul',
    {},
    ...matches
      .filter((m) => m.status === 'missing')
      .map((m) => el('li', {}, el('b', {}, titleOf(m.id)), ` ${m.reason}`)),
  )

/** What other stories need. Without any found story, also a route to the examples. */
export function missingStories(w: Wizard, matches: Match[]): HTMLElement | null {
  if (matches.every((m) => m.status !== 'missing')) return null
  if (matches.some((m) => m.status !== 'missing'))
    return el('details', {}, el('summary', {}, 'What other stories need'), missingList(matches))
  return box(
    'No story fits the selected devices yet',
    el('p', {}, 'Go back and select a device, or add one of these to Home Assistant:'),
    missingList(matches),
    button('See the fictional examples', () => w.go(3), { class: 'choice', id: 'examples' }),
  )
}
