import type { Period } from '../src/time.ts'
import type { Api, Recap } from './api.ts'
import { button, el, swap, type Child } from './dom.ts'
import { controls, renewStatus } from './owner.ts'
import { currentOf, entriesOf, isWaiting, tell, type Entry, type Page, type View } from './page.ts'
import { alertBox, hero } from './parts.ts'
import { datesOf, story } from './story.ts'
import { openTheme, topRow } from './theme.ts'
import { messageOf } from './wizard.ts'

/** Between two looks at an import that runs. */
const AGAIN = 5_000

const periods: Record<Period, string> = {
  week: 'Week',
  month: 'Month',
  quarter: 'Quarter',
  year: 'Year',
  decade: 'Decade',
}

const failed = (problem: string, retry: () => void) =>
  alertBox(problem, button('Try again', retry, { class: 'choice', id: 'retry' }))

/** The page before the first reply. */
export const opening = (problem: string, retry: () => void) =>
  el(
    'article',
    {},
    hero(
      'Your home, wrapped.',
      problem ? 'The recap is not available.' : 'Loading…',
      'electricity',
    ),
    !!problem && el('div', { class: 'body' }, failed(problem, retry)),
  )

/** Shows another view. A question or a note of the owner controls belongs to the earlier one. */
function go(p: Page, view: View) {
  Object.assign(p, { confirm: null, failure: '', deleted: [] })
  // Today is empty, so that a page that stays open overnight finds the new day.
  void p.load(view.anchor >= p.recap!.today ? { ...view, anchor: '' } : view)
}

function navigation(p: Page, recap: Recap): Child[] {
  const { period, previous, next } = recap
  const step = (label: string, anchor: string | null, id: string) =>
    button(label, () => p.go({ period, anchor: anchor! }), { id, disabled: anchor === null })
  return [
    el(
      'nav',
      { class: 'periods', 'aria-label': 'Period' },
      ...Object.entries(periods).map(([name, label]) =>
        button(label, () => p.go({ ...p.shown, period: name as Period }), {
          id: `period-${name}`,
          'aria-pressed': String(name === period),
        }),
      ),
    ),
    el(
      'div',
      { class: 'row dates' },
      step(`← Previous ${period}`, previous, 'previous'),
      el('b', {}, p.loading ? `${datesOf(recap)} · Loading…` : datesOf(recap)),
      step(`Next ${period} →`, next, 'next'),
    ),
  ]
}

/** By the last reply, because its status can be newer than the page. */
const announce = (p: Page, entry: Entry) =>
  p.say(`${entry.title}. ${tell(p.recap!, entry).headline} ${datesOf(p.recap!)}`)

function picker(p: Page, entries: Entry[], current: Entry): HTMLElement {
  const pick = (entry: Entry) => {
    Object.assign(p, { selected: entry.id, bin: -1, confirm: null, failure: '', deleted: [] })
    p.draw()
    announce(p, entry)
  }
  return el(
    'div',
    { class: 'body wrap', role: 'group', 'aria-label': 'Stories' },
    ...entries.map((entry) =>
      button(entry.title, () => pick(entry), {
        class: 'choice',
        id: `story-${entry.id}`,
        'aria-pressed': String(entry === current),
      }),
    ),
  )
}

/** Without any story, so also without stored days of a removed one. */
function empty(p: Page, { demo }: Recap): Child[] {
  return [
    hero('No story is selected.', 'Choose your stories in the setup.', 'electricity'),
    !!p.setup &&
      !demo &&
      el(
        'div',
        { class: 'body' },
        button('Choose stories', p.setup, { class: 'choice', disabled: p.busy }),
      ),
  ]
}

function view(p: Page): Child[] {
  const { recap } = p
  const retry = () => void p.load(p.wanted)
  if (!recap) return [opening(p.problem, retry)]
  const entries = entriesOf(recap, p.selected)
  const current = currentOf(entries, p.selected)
  return [
    topRow(recap.demo && el('span', { class: 'tag' }, 'Fictional demo')),
    el(
      'article',
      { class: 'recap', 'aria-busy': p.loading && 'true' },
      ...navigation(p, recap),
      !!p.problem && el('div', { class: 'body' }, failed(p.problem, retry)),
      ...(current ? [...story(p, recap, current), picker(p, entries, current)] : empty(p, recap)),
      !recap.demo && controls(p, recap, current),
    ),
  ]
}

async function load(p: Page, wanted: View, message?: string) {
  const turn = ++p.turn
  Object.assign(p, { wanted, loading: true, problem: '' })
  p.draw()
  p.say('Loading…')
  let recap: Recap | null = null
  let problem = ''
  try {
    recap = await p.api.recap(wanted.period, wanted.anchor)
  } catch (error) {
    problem = messageOf(error)
  }
  if (turn !== p.turn) return
  Object.assign(p, { loading: false, problem })
  if (recap) Object.assign(p, { recap, shown: wanted, bin: -1 })
  const current = recap && presentOf(p, recap)
  // The first story also stays selected when other dates give another order.
  p.selected ||= current?.id ?? ''
  p.draw()
  if (message) p.say(message)
  else if (recap && current) announce(p, current)
  else p.say('')
  follow(p)
}

/** Looks again later, while the service will soon have something else to tell. */
function follow(p: Page) {
  clearTimeout(p.timer)
  if (p.recap && isWaiting(p.recap)) p.timer = setTimeout(() => void look(p), AGAIN)
}

/**
 * The owner waits for something, or reads something that a new page would close or say again. An
 * error is an alert, which a screen reader says each time that it is drawn.
 */
const isHeld = (p: Page) =>
  p.busy ||
  p.loading ||
  !!(p.confirm || p.failure || p.problem || document.activeElement?.closest('#note'))

/** Loads the shown view again, without a word when it fails. */
async function look(p: Page) {
  if (!p.isOpen()) return
  if (isHeld(p)) return follow(p)
  const { turn, shown } = p
  const recap = await p.api.recap(shown.period, shown.anchor).catch(() => null)
  // After a load of the owner, that load follows.
  if (turn !== p.turn || !p.isOpen()) return
  if (recap && !isHeld(p)) renew(p, recap)
  follow(p)
}

const presentOf = (p: Page, recap: Recap) => currentOf(entriesOf(recap, p.selected), p.selected)

const headlineOf = (p: Page, recap: Recap) => {
  const entry = presentOf(p, recap)
  return entry && tell(recap, entry).headline
}

/** What the page shows of a reply, except for the facts that `renewStatus` shows. */
function contentOf(p: Page, recap: Recap): string {
  const own = ['state', 'lastCheck', 'earliest', ...(p.expanded ? [] : ['lastImport'])]
  // A pause also changes the button.
  const isPaused = recap.status.state === 'paused'
  return JSON.stringify([headlineOf(p, recap), isPaused, recap], (key, value: unknown) =>
    own.includes(key) ? undefined : value,
  )
}

/** Draws the page only when it has something new, because that costs a screen reader its place. */
function renew(p: Page, reply: Recap) {
  const before = p.recap!
  // The days of an import that runs come all at once, when it is done.
  const recap = isWaiting(reply) ? { ...before, status: reply.status } : reply
  p.recap = recap
  if (contentOf(p, before) === contentOf(p, recap)) return renewStatus(recap)
  p.draw()
  const current = presentOf(p, recap)
  if (current && headlineOf(p, before) !== headlineOf(p, recap)) announce(p, current)
}

/** Shows the illustrated recap in `root`. `setup` opens the wizard. */
export function mountRecap(root: HTMLElement, api: Api, setup?: () => void): void {
  openTheme()
  const stage = el('div')
  const status = el('p', { role: 'status', class: 'sr' })
  const now: View = { period: 'week', anchor: '' }
  const p: Page = {
    api,
    setup,
    recap: null,
    shown: now,
    wanted: now,
    loading: false,
    problem: '',
    turn: 0,
    timer: undefined,
    selected: '',
    expanded: false,
    bin: -1,
    confirm: null,
    busy: false,
    failure: '',
    deleted: [],
    draw: () => swap(stage, ...view(p)),
    isOpen: () => stage.isConnected,
    say: (text) => {
      status.textContent = text
    },
    go: (view) => go(p, view),
    load: (wanted, message) => load(p, wanted, message),
  }
  root.replaceChildren(stage, status)
  void p.load(now)
}
