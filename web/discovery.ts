import { aliasesOf } from '../src/catalogue.ts'
import type { RequestPreview } from '../src/discovery.ts'
import { button, el, swap, type Child } from './dom.ts'
import {
  alertBox,
  box,
  checkbox,
  footer,
  hero,
  missingStories,
  showsOf,
  storyRow,
} from './parts.ts'
import { titleOf } from './samples.ts'
import {
  edited,
  matchesOf,
  messageOf,
  nameOf,
  PROMPTS,
  selectedItems,
  type Wizard,
} from './wizard.ts'

/** Runs one call. A reply that arrives after an edit belongs to an older state, and is discarded. */
async function ask<T>(w: Wizard, busy: string, call: () => Promise<T>, use: (reply: T) => string) {
  const { ai, revision } = w
  ai.busy = busy
  ai.problem = ''
  ai.paint()
  let news = ''
  try {
    const reply = await call()
    if (revision === w.revision) news = use(reply)
  } catch (error) {
    if (revision === w.revision) ai.problem = messageOf(error)
  }
  if (revision !== w.revision) return
  ai.busy = ''
  ai.paint()
  w.say(news)
}

function review(w: Wizard) {
  const { ai } = w
  if (ai.busy) return
  Object.assign(ai, { request: null, approved: false, sent: false, answer: null })
  const question = ai.custom.trim() || ai.prompt
  const call = () => w.api.previewRequest(selectedItems(w), question, ai.provider)
  void ask(w, 'Preparing the request…', call, (request) => {
    ai.request = request
    return 'The request is ready for your review.'
  })
}

function send(w: Wizard) {
  const { ai } = w
  const { request, approved } = ai
  if (!request || !approved || ai.sent || ai.busy) return
  ai.sent = true
  ai.since = performance.now()
  const call = () => w.api.suggest(request)
  void ask(w, `Waiting for an answer from ${labelOf(w, request)}.`, call, (answer) => {
    ai.answer = answer
    return 'The answer has arrived.'
  })
}

const labelOf = (w: Wizard, { provider }: RequestPreview) =>
  w.setup.providers.find((p) => p.id === provider)?.label ?? ''

/** What the owner waits for. The seconds are in no live region, so nothing reads them aloud. */
function busyLine({ ai }: Wizard): HTMLElement {
  const seconds = el('span')
  const marker = el('span', { class: 'marker', 'aria-hidden': 'true' })
  const line = el('p', { class: 'busy', tabindex: -1 }, marker, ai.busy, seconds)
  if (!ai.sent) return line
  const count = () => {
    const passed = Math.floor((performance.now() - ai.since) / 1000)
    seconds.textContent = ` Seconds so far: ${passed}. Wrapped stops waiting after 60 seconds.`
  }
  count()
  // Each end of the wait, and each other page, takes this line away.
  const timer = setInterval(() => (line.isConnected ? count() : clearInterval(timer)), 1000)
  return line
}

function requestBox(w: Wizard, request: RequestPreview): HTMLElement {
  const items = aliasesOf(selectedItems(w))
  const names = request.devices.map(({ alias }) => `${alias} = ${nameOf(w, items.get(alias)!)}`)
  return box(
    'This is the complete request',
    el('p', {}, `Provider: ${labelOf(w, request)} (${request.provider})`),
    el(
      'p',
      {},
      'The provider can run in the cloud. Your own text is sent as you typed it. Wrapped adds no reading, history, room, label or entity id of a device.',
    ),
    el('pre', {}, request.instructions),
    names.length > 0 && el('p', {}, `Only you see these names: ${names.join(', ')}.`),
  )
}

function answerBox(w: Wizard): HTMLElement | null {
  const { answer } = w.ai
  if (!answer) return null
  const local = new Map(matchesOf(w).map((m) => [m.id, m]))
  const suggested = answer.flatMap(({ id, reason, suggested }) => {
    const match = local.get(id)
    return match && suggested ? [{ match, reason: el('p', { class: 'reason' }, reason) }] : []
  })
  const found = suggested.filter(({ match }) => match.status !== 'missing')
  const ideas = suggested.filter(({ match }) => match.status === 'missing')
  return el(
    'div',
    { class: 'box answer' },
    el('h2', { tabindex: -1 }, 'Answer of the AI Task'),
    !suggested.length &&
      el('p', {}, 'The AI Task gave no usable answer in time. Your offline list is kept.'),
    ...found.map(({ match, reason }) =>
      storyRow(w, match, reason, match.status === 'confirm' && el('p', {}, match.reason)),
    ),
    ideas.length > 0 &&
      el(
        'div',
        { class: 'ideas' },
        el('b', {}, 'Ideas for later'),
        el(
          'ul',
          {},
          ...ideas.map(({ match, reason }) =>
            el('li', {}, el('b', {}, titleOf(match.id)), reason, el('small', {}, match.reason)),
          ),
        ),
      ),
  )
}

/** The part below the question. It changes with each edit. */
function request(w: Wizard): Child[] {
  const { ai } = w
  const approve = (approved: boolean) => {
    ai.approved = approved
    ai.paint()
  }
  const approval = checkbox(
    ai.approved,
    approve,
    'approve',
    'I approve exactly this request. Send it once.',
  )
  return [
    button('Review request', () => review(w), {
      class: 'choice',
      id: 'review-request',
      disabled: !ai.provider,
    }),
    !ai.provider && el('p', { class: 'hint' }, 'Choose a provider first.'),
    ai.request && requestBox(w, ai.request),
    ...(ai.sent
      ? [
          el(
            'p',
            { class: 'hint' },
            'This approval is used. To ask again, review the request again.',
          ),
        ]
      : [
          ai.request && approval,
          button('Send', () => send(w), {
            class: 'primary',
            id: 'send',
            disabled: !ai.request || !ai.approved,
          }),
        ]),
    ai.busy && busyLine(w),
    ai.problem &&
      alertBox(
        ai.problem,
        el('p', {}, 'Your choices are kept. To try again, review the request again.'),
      ),
    answerBox(w),
  ]
}

function question(w: Wizard, change: () => void): Child[] {
  const { ai } = w
  const provider = el(
    'select',
    {
      id: 'provider',
      change: () => {
        ai.provider = provider.value
        change()
      },
    },
    el('option', { value: '' }, 'Choose a provider'),
    ...w.setup.providers.map(({ id, label }) =>
      el('option', { value: id, selected: id === ai.provider }, label),
    ),
  )
  const prompts = PROMPTS.map((prompt) =>
    button(
      prompt,
      () => {
        ai.prompt = prompt
        ai.custom = own.value = ''
        press()
        change()
      },
      { class: 'choice' },
    ),
  )
  const press = () => {
    for (const [i, prompt] of PROMPTS.entries())
      prompts[i]!.setAttribute('aria-pressed', String(!ai.custom.trim() && prompt === ai.prompt))
  }
  const own = el('input', {
    type: 'text',
    id: 'question',
    maxlength: 300,
    value: ai.custom,
    input: () => {
      ai.custom = own.value
      press()
      change()
    },
  })
  press()
  return [
    el('div', { class: 'fields' }, el('label', {}, 'Provider', provider)),
    el('div', { class: 'wrap', role: 'group', 'aria-label': 'Question' }, ...prompts),
    el('div', { class: 'fields' }, el('label', {}, 'Or ask your own question', own)),
  ]
}

function aiSection(w: Wizard): Child[] {
  const { ai } = w
  const turn = (on: boolean) => {
    ai.on = on
    edited(w)
    w.refresh()
  }
  const about =
    'Optional. Nothing is sent until you approve a request. Everything works without it.'
  const toggle = checkbox(ai.on, turn, 'ai', 'Try AI discovery', el('small', {}, about))
  if (!ai.on) return [toggle]
  if (!w.setup.providers.length)
    return [
      toggle,
      box('No provider', el('p', {}, 'Home Assistant has no AI Task, so there is nobody to ask.')),
    ]
  const region = el('div')
  ai.paint = () => swap(region, ...request(w))
  const change = () => {
    edited(w)
    ai.paint()
  }
  ai.paint()
  return [toggle, ...question(w, change), region]
}

export function discovery(w: Wizard): Child[] {
  const matches = matchesOf(w)
  const found = matches.filter((m) => m.status !== 'missing')
  const count = `${found.length} possible ${found.length === 1 ? 'story' : 'stories'}.`
  return [
    hero(
      'What could we learn?',
      `${count} Built-in rules match your devices, offline.`,
      'air',
      'mint',
    ),
    el(
      'div',
      { class: 'body' },
      found.length > 0 && el('h2', {}, 'Found in your home'),
      found.length > 0 &&
        el(
          'ul',
          {},
          ...found.map((m) => el('li', {}, el('b', {}, titleOf(m.id)), ` ${showsOf(m.id)}`)),
        ),
      missingStories(w, matches),
      ...aiSection(w),
    ),
    footer(
      w,
      button('Review matches →', () => w.go(2), { class: 'primary' }),
    ),
  ]
}
