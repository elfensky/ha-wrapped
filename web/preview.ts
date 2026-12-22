import type { Item } from '../src/ha.ts'
import { button, el, type Child } from './dom.ts'
import { alertBox, box, footer, hero, showsOf } from './parts.ts'
import { sampleOf, samples, titleOf } from './samples.ts'
import { sceneOf } from './scenes.ts'
import { nameOf, outcomeOf, selectedItems, type Wizard } from './wizard.ts'

const notice = (...children: Child[]) => el('div', { class: 'box notice' }, ...children)

/** What stays open, and what the save changes for stored stories. */
function notices(w: Wizard, outcome: ReturnType<typeof outcomeOf>): Child[] {
  const { chosen, open, blocked, empty, restarted, stopped } = outcome
  const list = (items: Item[]) => items.map((i) => nameOf(w, i)).join(', ')
  const drafts = selectedItems(w).filter((i) => w.drafts.has(i))
  const toReview = button('Answer in Review', () => w.go(2), {
    class: 'choice',
    disabled: w.saving,
  })
  const waiting =
    (open.length > 0 || drafts.length > 0) &&
    notice(
      open.length > 0 && el('p', {}, `These devices still need an answer: ${list(open)}.`),
      open.length > 0 &&
        el('p', {}, blocked ? 'Answer or skip them before you save.' : 'The save leaves them out.'),
      drafts.length > 0 && el('p', {}, `You did not submit your answer for: ${list(drafts)}.`),
      drafts.length > 0 && el('p', {}, 'The save does not use what you typed or chose there.'),
      toReview,
    )
  if (blocked) return [waiting]
  const isStored = w.setup.ids.length > 0 || w.setup.items.some((i) => i.selected)
  const unsaved = isStored
    ? 'Your changes are not stored yet. They apply after you save.'
    : 'Nothing is stored yet. Collection starts after you save, unless it is paused.'
  const isRestart = restarted.length > 0 || stopped.some((s) => s.restarts)
  return [
    waiting,
    restarted.length > 0 &&
      notice(
        el('p', {}, `These stories start again tomorrow: ${restarted.map(titleOf).join(', ')}.`),
        el('p', {}, 'Their earlier days stay separate.'),
      ),
    ...stopped.map(({ id, restarts }) =>
      notice(
        el('p', {}, `${titleOf(id)} stops with this save.`),
        restarts &&
          el('p', {}, 'If you choose it again, it starts again tomorrow at the earliest.'),
      ),
    ),
    isRestart &&
      el(
        'p',
        {},
        'Was the saved choice wrong? Then delete these stories first on the recap page. The new choice then starts at once, unless collection is paused.',
      ),
    el(
      'p',
      {},
      chosen.length
        ? unsaved
        : empty
          ? 'No story is selected, so there is nothing to save. Go back to choose one.'
          : 'No story is selected, so this save stops the collection. Stored days stay until you delete them on the recap page.',
    ),
  ]
}

export function preview(w: Wizard): Child[] {
  const outcome = outcomeOf(w)
  const { chosen, empty, blocked } = outcome
  // Without a chosen story, the examples show what the owner could get.
  const shown = chosen.length ? chosen : Object.keys(samples)
  const current = shown.includes(w.example) ? w.example : shown[0]!
  const { headline, text } = sampleOf(current)
  const pick = (id: string) => {
    w.example = id
    w.refresh()
    w.say(`${sampleOf(id).headline}. ${sampleOf(id).text}`)
  }
  return [
    hero(headline, text, sceneOf(current), sceneOf(current)),
    el(
      'div',
      { class: 'body' },
      el(
        'div',
        { class: 'row' },
        el('h2', {}, 'A sample week'),
        el('span', { class: 'tag' }, 'Fictional example'),
      ),
      el('p', { class: 'hint' }, 'These numbers are invented. They are not from your home.'),
      el(
        'div',
        { class: 'wrap', role: 'group', 'aria-label': 'Example' },
        ...shown.map((id) =>
          button(titleOf(id), () => pick(id), {
            class: 'choice',
            id: `example-${id}`,
            'aria-pressed': String(id === current),
          }),
        ),
      ),
      box(titleOf(current), el('p', {}, showsOf(current))),
      ...notices(w, outcome),
      w.problem && alertBox(w.problem, el('p', {}, 'Your choices are kept. Save again to retry.')),
    ),
    footer(
      w,
      button(w.saving ? 'Saving…' : 'Save selection', w.save, {
        class: 'primary',
        id: 'save',
        'aria-disabled': w.saving ? 'true' : null,
        disabled: empty || blocked,
      }),
    ),
  ]
}
