import type { Period } from '../src/time.ts'
import type { Api, Recap } from './api.ts'
import { button, el, swap, type Child } from './dom.ts'
import { dateText } from './format.ts'
import { controls } from './owner.ts'
import { currentOf, entriesOf, tell, type Entry, type Page, type View } from './page.ts'
import { alertBox, hero } from './parts.ts'
import { datesOf, story } from './story.ts'
import { openTheme, topRow } from './theme.ts'
import { messageOf } from './wizard.ts'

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
  Object.assign(p, { confirm: null, failure: '', note: '' })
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

const announce = (p: Page, recap: Recap, entry: Entry) =>
  p.say(`${entry.title}. ${tell(recap, entry).headline} ${datesOf(recap)}`)

function picker(p: Page, recap: Recap, entries: Entry[], current: Entry): HTMLElement {
  const pick = (entry: Entry) => {
    Object.assign(p, { selected: entry.id, bin: -1, confirm: null, failure: '', note: '' })
    p.draw()
    announce(p, recap, entry)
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

/** Without any story in this period. Stored days of removed stories can be in another one. */
function empty(p: Page, { status, demo }: Recap): Child[] {
  const { earliest } = status
  const about = earliest
    ? `Stored days exist since ${dateText(earliest)}. Go to another period to see them, or choose stories in the setup.`
    : 'Choose your stories in the setup.'
  return [
    hero('No story is selected.', about, 'electricity'),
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
      { 'aria-busy': p.loading && 'true' },
      ...navigation(p, recap),
      !!p.problem && el('div', { class: 'body' }, failed(p.problem, retry)),
      ...(current
        ? [...story(p, recap, current), picker(p, recap, entries, current)]
        : empty(p, recap)),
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
  const current = recap && currentOf(entriesOf(recap, p.selected), p.selected)
  // The first story also stays selected when other dates give another order.
  p.selected ||= current?.id ?? ''
  p.draw()
  if (message) p.say(message)
  else if (recap && current) announce(p, recap, current)
  else p.say('')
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
    selected: '',
    expanded: false,
    bin: -1,
    confirm: null,
    busy: false,
    failure: '',
    note: '',
    draw: () => swap(stage, ...view(p)),
    say: (text) => {
      status.textContent = text
    },
    go: (view) => go(p, view),
    load: (wanted, message) => load(p, wanted, message),
  }
  root.replaceChildren(stage, status)
  void p.load(now)
}
