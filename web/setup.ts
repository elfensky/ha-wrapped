import type { Api, Setup } from './api.ts'
import { devices } from './devices.ts'
import { discovery } from './discovery.ts'
import { button, el, swap } from './dom.ts'
import { alertBox, hero } from './parts.ts'
import { preview } from './preview.ts'
import { review } from './review.ts'
import { topRow } from './theme.ts'
import { chosenIds, edited, messageOf, PROMPTS, selectedItems, type Wizard } from './wizard.ts'

const steps = [
  { name: 'Devices', draw: devices },
  { name: 'Discovery', draw: discovery },
  { name: 'Review', draw: review },
  { name: 'Preview', draw: preview },
]

type State = Omit<Wizard, 'go' | 'refresh' | 'say' | 'reset' | 'save'>

const initial = (api: Api, setup: Setup): State => ({
  api,
  setup,
  items: structuredClone(setup.items),
  ids: new Set(setup.ids),
  step: 0,
  filter: { text: '', area: '', others: false },
  open: new Map(),
  drafts: new Map(),
  skipped: new Set(),
  example: '',
  saving: false,
  problem: '',
  ai: {
    on: false,
    provider: '',
    prompt: PROMPTS[0]!,
    custom: '',
    request: null,
    approved: false,
    sent: false,
    answer: null,
    busy: '',
    since: 0,
    problem: '',
    paint: () => {},
  },
  revision: 0,
})

const navigation = (w: Wizard) =>
  steps.map(({ name }, i) =>
    button(`${i < w.step ? '✓' : i + 1} ${name}`, () => w.go(i), {
      id: `step-${i}`,
      class: i < w.step && 'done',
      'aria-current': i === w.step && 'step',
      disabled: i > w.step || w.saving,
    }),
  )

async function save(w: Wizard, finish: (ids: string[]) => void) {
  if (w.saving) return
  w.saving = true
  w.problem = ''
  w.refresh()
  const ids = chosenIds(w)
  try {
    await w.api.saveSelection(selectedItems(w), ids)
  } catch (error) {
    w.saving = false
    w.problem = messageOf(error)
    w.refresh()
    return
  }
  // An answer of the AI Task that is still on its way has no use after the save.
  edited(w)
  finish(ids)
}

/**
 * Shows the setup wizard in `root`. Calls `done` after a successful save. `back` leaves the wizard
 * without a save.
 */
export function mountSetup(
  root: HTMLElement,
  api: Api,
  done?: () => void,
  back?: () => void,
): void {
  const nav = el('nav', { 'aria-label': 'Setup steps' })
  const stage = el('div')
  const status = el('p', { role: 'status', class: 'sr' })
  const say = (text: string) => {
    status.textContent = text
  }
  const leave = back && button('← Back to the recap', back)
  root.replaceChildren(topRow(leave), el('article', {}, nav, stage, status))

  const finish = (ids: string[]) => {
    nav.replaceChildren()
    const title = ids.length ? 'Ready for a recap.' : 'Collection has stopped.'
    stage.replaceChildren(hero(title, 'Your selection is saved.', 'air', 'mint'))
    stage.querySelector('h1')!.focus()
    done?.()
  }

  const start = (setup: Setup): Wizard => {
    const refresh = () => {
      // Behind another page, a failed save would stay unseen.
      if (leave) leave.disabled = w.saving
      swap(nav, ...navigation(w))
      swap(stage, ...steps[w.step]!.draw(w))
    }
    const w: Wizard = {
      ...initial(api, setup),
      refresh,
      say,
      go: (step) => {
        w.step = step
        w.problem = ''
        say('')
        refresh()
        stage.querySelector('h1')!.focus()
      },
      reset: () => {
        // A reply that is still on its way must not speak into the new state.
        edited(w)
        start(setup).go(0)
      },
      save: () => void save(w, finish),
    }
    return w
  }

  let loading = false
  const load = async () => {
    if (loading) return
    loading = true
    const running = stage.querySelector('#retry')
    running?.setAttribute('aria-disabled', 'true')
    running?.replaceChildren('Trying again…')
    say('Reading the devices of Home Assistant…')
    try {
      const w = start(await api.inventory())
      say('')
      w.refresh()
    } catch (error) {
      const retry = button('Try again', () => void load(), { class: 'choice', id: 'retry' })
      swap(
        stage,
        hero('Meet your home.', 'The devices are not available.', 'electricity'),
        el('div', { class: 'body' }, alertBox(messageOf(error), retry)),
      )
    } finally {
      loading = false
    }
  }
  stage.append(hero('Meet your home.', 'Reading the devices of Home Assistant…', 'electricity'))
  void load()
}
