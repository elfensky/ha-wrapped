import { needOf } from '../src/selection.ts'
import type { Status } from '../src/store.ts'
import type { Recap } from './api.ts'
import { baseOf } from './captions.ts'
import { button, el, type Child } from './dom.ts'
import { dateText, momentText } from './format.ts'
import type { Entry, Page } from './page.ts'
import { alertBox, checkbox } from './parts.ts'
import { titleOf } from './samples.ts'
import { facts } from './story.ts'
import { messageOf } from './wizard.ts'

const states: Record<Status['state'], string> = {
  collecting: 'Collecting',
  paused: 'Paused',
  offline: 'Offline. Home Assistant does not answer, and this time can stay blank.',
  idle: 'Collects nothing now.',
}

const count = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`

/** Runs one action of the owner at a time. */
async function act(p: Page, work: () => Promise<void>, done: () => void) {
  if (p.busy) return
  p.busy = true
  p.failure = ''
  p.note = ''
  p.draw()
  try {
    await work()
  } catch (error) {
    p.failure = messageOf(error)
  }
  p.busy = false
  if (p.failure) p.draw()
  else done()
}

/** The second step gets the focus, and gives it back to the button that opened it. */
function ask(p: Page, confirm: Page['confirm'], focus: string) {
  p.confirm = confirm
  p.failure = ''
  p.note = ''
  p.draw()
  document.getElementById(focus)?.focus()
}

function pauseControl(p: Page, { status }: Recap): Child[] {
  if (status.state === 'idle') return []
  const isPaused = status.state === 'paused'
  const change = () =>
    act(
      p,
      () => p.api.pause(!isPaused),
      () => void p.load(p.wanted, isPaused ? 'Collection runs again.' : 'Collection is paused.'),
    )
  return [
    button(isPaused ? 'Resume collection' : 'Pause collection', () => void change(), {
      class: 'choice',
      id: 'pause',
      'aria-disabled': p.busy && 'true',
    }),
    el(
      'p',
      { class: 'hint' },
      'A day with a pause stays blank for good, except for the time that was measured live.',
    ),
  ]
}

const question = (title: string, ...children: Child[]) =>
  el(
    'div',
    { class: 'box notice', id: 'confirm', role: 'group', 'aria-label': title, tabindex: -1 },
    el('b', {}, title),
    ...children,
  )

function deletion(p: Page, recap: Recap, id: string): HTMLElement {
  const title = titleOf(id)
  const own = needOf(id).facts
  const sharing = recap.ids.filter((i) => i !== id && needOf(i).facts.some((f) => own.includes(f)))
  const isOther = (i: string) => baseOf(i) !== id
  const remove = () =>
    act(
      p,
      () => p.api.deleteStory(id),
      () => {
        // The next reply can fail, and the deleted days must be gone from the page all the same.
        const { ids, stories } = p.recap!
        const left = { ids: ids.filter(isOther), stories: stories.filter((s) => isOther(s.id)) }
        p.recap = { ...p.recap!, ...left }
        if (!isOther(p.selected)) p.selected = left.stories[0]?.id ?? left.ids[0] ?? ''
        p.confirm = null
        p.note = `${title} is deleted.`
        void p.load(p.wanted, p.note)
        document.getElementById('note')?.focus()
      },
    )
  return question(
    `Delete ${title}?`,
    el('p', {}, 'This deletes the story and all its days, also those of earlier setups.'),
    sharing.length > 0 &&
      el('p', {}, `The days that ${sharing.map(titleOf).join(' and ')} also uses stay stored.`),
    el('p', {}, 'This cannot be undone.'),
    button(p.busy ? 'Deleting…' : `Delete ${title}`, () => void remove(), {
      class: 'choice',
      id: 'delete-now',
      'aria-disabled': p.busy && 'true',
    }),
    button('Keep it', () => ask(p, null, 'delete'), { class: 'choice', disabled: p.busy }),
  )
}

function resetting(p: Page, sure: boolean): HTMLElement {
  const reset = () =>
    act(p, p.api.reset, () => {
      Object.assign(p, { recap: null, selected: '', confirm: null })
      if (p.setup) p.setup()
      else void p.load({ period: 'week', anchor: '' })
    })
  const agree = (checked: boolean) => {
    p.confirm = { reset: true, sure: checked }
    p.draw()
  }
  return question(
    'Reset everything?',
    el(
      'p',
      {},
      'This deletes everything: all stored days, the stories and the confirmed devices. It cannot be undone.',
    ),
    checkbox(sure, agree, 'sure', 'I want to delete everything'),
    button(p.busy ? 'Deleting…' : 'Delete everything', () => void reset(), {
      class: 'choice',
      id: 'reset-now',
      disabled: !sure,
      'aria-disabled': p.busy && 'true',
    }),
    button('Keep everything', () => ask(p, null, 'reset'), { class: 'choice', disabled: p.busy }),
  )
}

function statusFacts({ status, zone }: Recap): HTMLElement {
  const { state, lastCheck, lastImport, earliest, failedDates } = status
  return facts(
    ['State', states[state]],
    ['Last check', momentText(lastCheck, zone)],
    ['Last import', momentText(lastImport, zone)],
    ['Earliest date', earliest ? dateText(earliest) : 'None yet'],
    failedDates.length > 0 && [
      'Failed dates',
      el(
        'details',
        {},
        el('summary', {}, `${count(failedDates.length, 'day', 'days')} could not be imported`),
        failedDates.map(dateText).join(', '),
      ),
    ],
  )
}

/** The status of the collection, and what the owner can do about it. */
export function controls(p: Page, recap: Recap, entry: Entry | undefined): HTMLElement {
  const { review } = recap.status
  const { confirm, setup } = p
  const id = entry && baseOf(entry.id)
  return el(
    'section',
    { class: 'body controls', 'aria-labelledby': 'collection' },
    el('h2', { id: 'collection' }, 'Collection'),
    statusFacts(recap),
    review.length > 0 &&
      el(
        'div',
        { class: 'box notice' },
        el(
          'p',
          {},
          `${count(review.length, 'device needs', 'devices need')} a new choice: ${review.join(', ')}`,
        ),
        setup && button('Choose in the setup', setup, { class: 'choice', disabled: p.busy }),
      ),
    !!p.note &&
      el(
        'div',
        { class: 'box notice', id: 'note', tabindex: -1 },
        el('p', {}, p.note),
        setup && el('p', {}, 'You can choose it again in the setup. It then starts at once.'),
        setup && button('Set it up again', setup, { class: 'choice' }),
      ),
    ...pauseControl(p, recap),
    !!p.failure && alertBox(p.failure),
    confirm && ('reset' in confirm ? resetting(p, confirm.sure) : deletion(p, recap, confirm.id)),
    el(
      'div',
      { class: 'wrap' },
      setup && button('Change setup', setup, { class: 'choice', id: 'setup', disabled: p.busy }),
      !!id &&
        button(`Delete ${titleOf(id)}…`, () => ask(p, { id }, 'confirm'), {
          class: 'choice',
          id: 'delete',
          disabled: p.busy,
        }),
      button('Reset everything…', () => ask(p, { reset: true, sure: false }, 'confirm'), {
        class: 'choice',
        id: 'reset',
        disabled: p.busy,
      }),
    ),
  )
}
