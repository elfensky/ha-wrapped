import { button, el, type Child } from './dom.ts'
import { alertBox, box, footer, hero, showsOf } from './parts.ts'
import { sampleOf, samples, titleOf } from './samples.ts'
import { chosenIds, consequences, stuckItems, type Wizard } from './wizard.ts'

export function preview(w: Wizard): Child[] {
  const chosen = chosenIds(w)
  // Without a chosen story, the examples show what the owner could get.
  const shown = chosen.length ? chosen : Object.keys(samples)
  const current = shown.includes(w.example) ? w.example : shown[0]!
  const { headline, text } = sampleOf(current)
  const open = stuckItems(w).map((i) => i.label)
  const pick = (id: string) => {
    w.example = id
    w.refresh()
    w.say(`${sampleOf(id).headline}. ${sampleOf(id).text}`)
  }
  return [
    hero(headline, text),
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
      ...consequences(w).map((notice) => el('p', { class: 'box notice' }, notice)),
      open.length > 0 &&
        el('p', { class: 'box notice' }, `${open.join(', ')} still needs an answer in Review.`),
      el(
        'p',
        {},
        chosen.length
          ? 'Nothing is stored yet. Collection starts after you save.'
          : 'No story is selected, so there is nothing to save. Go back to choose one.',
      ),
      w.problem && alertBox(w.problem, el('p', {}, 'Your choices are kept. Save again to retry.')),
    ),
    footer(
      w,
      button(w.saving ? 'Saving…' : 'Save selection', w.save, {
        class: 'primary',
        id: 'save',
        'aria-disabled': w.saving ? 'true' : null,
        disabled: !chosen.length || open.length > 0,
      }),
    ),
  ]
}
