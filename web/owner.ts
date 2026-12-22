import { baseOf } from '../src/catalogue.ts'
import { needOf } from '../src/selection.ts'
import type { Status } from '../src/store.ts'
import type { Recap } from './api.ts'
import { button, el, type Child } from './dom.ts'
import { dateText, momentText } from './format.ts'
import { entriesOf, type Entry, type Page } from './page.ts'
import { alertBox, checkbox } from './parts.ts'
import { titleOf } from './samples.ts'
import { facts } from './story.ts'
import { messageOf } from './wizard.ts'

const states: Record<Status['state'], string> = {
  connecting: 'Connecting to Home Assistant…',
  collecting: 'Collecting',
  paused: 'Paused',
  offline:
    'Offline. Collection does not run now, and this time can stay blank. The log of the service gives the reason.',
  idle: 'Collects nothing now.',
}

const count = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`

/** Runs one action of the owner at a time. */
async function act(p: Page, work: () => Promise<void>, done: () => void) {
  if (p.busy) return
  p.busy = true
  p.failure = ''
  p.deleted = []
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
  p.deleted = []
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
      () => {
        // The next reply can fail, and the page must not show the old state.
        const state = isPaused ? 'connecting' : 'paused'
        p.recap = { ...p.recap!, status: { ...p.recap!.status, state } }
        void p.load(p.wanted, isPaused ? 'Collection runs again.' : 'Collection is paused.')
      },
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

const namesOf = (ids: string[]) => ids.map(titleOf).join(' and ')
const deletedText = (ids: string[]) => `${namesOf(ids)} ${ids.length > 1 ? 'are' : 'is'} deleted.`

/**
 * By the rule of the store, a deletion keeps only the facts that a chosen story reads. `sharing`
 * are those stories. `lost` are the removed stories that need a deleted fact.
 */
function effectOf({ ids, removed }: Recap, id: string) {
  const own = needOf(id).facts
  const reads = (facts: string[]) => (i: string) => needOf(i).facts.some((f) => facts.includes(f))
  const chosen = ids.filter((i) => i !== id)
  const kept = chosen.flatMap((i) => needOf(i).facts)
  const others = removed.filter((i) => i !== id)
  return {
    sharing: chosen.filter(reads(own)),
    lost: others.filter(reads(own.filter((f) => !kept.includes(f)))),
  }
}

/** The second click of a double click can land on a button that the first one brought there. */
const single = (act: () => void) => (event: Event) => {
  if ((event as MouseEvent).detail < 2) act()
}

function deletion(p: Page, recap: Recap, id: string): HTMLElement {
  const title = titleOf(id)
  const { sharing, lost } = effectOf(recap, id)
  const gone = [id, ...lost]
  const isOther = (i: string) => !gone.includes(baseOf(i))
  const remove = () =>
    act(
      p,
      // Each lost story can have facts of its own, which no story could show any more.
      () => p.api.deleteStories(gone),
      () => {
        // The next reply can fail, and the deleted days must be gone from the page all the same.
        const { ids, removed, stories } = p.recap!
        p.recap = {
          ...p.recap!,
          ids: ids.filter(isOther),
          removed: removed.filter(isOther),
          stories: stories.filter((s) => isOther(s.id)),
        }
        if (!isOther(p.selected)) p.selected = entriesOf(p.recap, '')[0]?.id ?? ''
        p.confirm = null
        p.deleted = gone
        void p.load(p.wanted, deletedText(gone))
        document.getElementById('note')?.focus()
      },
    )
  return question(
    `Delete ${title}?`,
    el('p', {}, 'This deletes the story and all its days, also those of earlier setups.'),
    sharing.length > 0 && el('p', {}, `The days that ${namesOf(sharing)} also uses stay stored.`),
    lost.length > 0 &&
      el(
        'p',
        {},
        `This also deletes the days of ${namesOf(lost)}, because no selected story keeps them.`,
      ),
    el('p', {}, 'This cannot be undone.'),
    button(
      p.busy ? 'Deleting…' : `Delete ${title}`,
      single(() => void remove()),
      {
        class: 'choice',
        id: 'delete-now',
        'aria-disabled': p.busy && 'true',
      },
    ),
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
    button(
      p.busy ? 'Deleting…' : 'Delete everything',
      single(() => void reset()),
      {
        class: 'choice',
        id: 'reset-now',
        disabled: !sure,
        'aria-disabled': p.busy && 'true',
      },
    ),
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
        el(
          'summary',
          { id: 'failed-dates' },
          `${count(failedDates.length, 'day', 'days')} could not be imported`,
        ),
        failedDates.map(dateText).join(', '),
      ),
    ],
  )
}

/** Shows a new status in the present page, so that the focus and an open list stay. */
export function renewStatus(recap: Recap): void {
  const shown = document.querySelectorAll('.controls dl > *')
  for (const [i, node] of [...statusFacts(recap).children].entries())
    if (shown[i] && shown[i].textContent !== node.textContent) shown[i].replaceWith(node)
}

/** The status of the collection, and what the owner can do about it. */
export function controls(p: Page, recap: Recap, entry: Entry | undefined): HTMLElement {
  const { review } = recap.status
  const { confirm, deleted, setup } = p
  const [them, start] = deleted.length > 1 ? ['them', 'They then start'] : ['it', 'It then starts']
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
        setup &&
          button('Choose in the setup', setup, { class: 'choice', id: 'review', disabled: p.busy }),
      ),
    deleted.length > 0 &&
      el(
        'div',
        { class: 'box notice', id: 'note', tabindex: -1 },
        el('p', {}, deletedText(deleted)),
        setup &&
          el(
            'p',
            {},
            `You can choose ${them} again in the setup. ${start} at once, unless collection is paused.`,
          ),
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
