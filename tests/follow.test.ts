// @vitest-environment jsdom
// What the recap does by itself while the first import runs.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Recap } from '../web/api.ts'
import {
  api,
  button,
  click,
  dates,
  fact,
  has,
  headline,
  home,
  open,
  page,
  reply,
  root,
  text,
} from './fake-recap.ts'

const RUNS = 'The first import runs…'
const facts = dates('2026-12-14', '2026-12-19').map((date) => fact('grid', date, 6))
const usual = { ids: ['grid', 'air:Office'] }
const first = { lastCheck: null, lastImport: null, earliest: null }

/** Lets the page wait, and then answers all that is ready. */
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const requests = () => api.recap.mock.calls
const state = () => text(root.querySelector('.controls dd'))
const confirm = () => root.querySelector('#confirm')

/** All that the status region said since the last call. */
const spoken: string[] = []
let watcher: MutationObserver
function listen() {
  spoken.length = 0
  watcher = new MutationObserver(() => spoken.push(text(root.querySelector('[role=status]'))))
  watcher.observe(root.querySelector('[role=status]')!, { childList: true, characterData: true })
}
/** Each element that got the focus. */
const focused = vi.fn<(event: FocusEvent) => void>()

async function show(change: Partial<typeof home> = {}, setup?: () => void) {
  const opening = open({ ...usual, ...change }, setup)
  await wait(1)
  await opening
  listen()
  document.addEventListener('focusin', focused)
}
async function tap(name: string) {
  click(name)
  await wait(1)
}
/** The import ends, and stored these days. */
const finish = (stored = facts) => {
  home.facts = stored
  Object.assign(home.status, {
    state: 'collecting',
    lastCheck: '2026-12-20T10:01:00.000Z',
    lastImport: '2026-12-20T10:01:00.000Z',
    earliest: '2026-12-14',
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  Object.assign(home.status, first, { state: 'connecting' })
})
afterEach(() => {
  watcher?.disconnect()
  document.removeEventListener('focusin', focused)
  focused.mockClear()
  // Without a page, no timer goes on.
  document.body.replaceChildren()
  vi.useRealTimers()
})

describe('the first import', () => {
  it.each(['connecting', 'collecting'] as const)('is told while %s', async (now) => {
    home.status.state = now
    await show()
    expect(headline()).toBe(RUNS)
    expect(page()).toContain('Days appear when it is done.')
    expect(page()).not.toContain('No data for these dates')
  })

  it.each<[string, Partial<typeof home.status>]>([
    ['after an import', { state: 'collecting', lastImport: '2026-12-20T02:15:00.000Z' }],
    ['after a resume', { state: 'connecting', lastImport: '2026-12-20T02:15:00.000Z' }],
    ['after failed dates', { state: 'collecting', failedDates: ['2026-12-03'] }],
    ['while offline', { state: 'offline' }],
    ['during a pause', { state: 'paused' }],
  ])('is not told %s', async (_, status) => {
    Object.assign(home.status, status)
    await show()
    expect(headline()).toBe('No data for these dates')
  })

  it('is not told of a removed story', async () => {
    await show({ ids: ['air:Office'], facts: [fact('grid', '2026-11-02', 6)] })
    await tap('Grid electricity')
    expect(headline()).toBe('No data for these dates')
  })
})

describe('the page', () => {
  it('loads the shown view again every five seconds, until the import is done', async () => {
    await show()
    await tap('Month')
    await wait(4_990)
    expect(requests()).toHaveLength(2)
    await wait(10)
    expect(requests()).toHaveLength(3)
    home.status.state = 'collecting'
    await wait(5_000)
    expect(state()).toBe('Collecting')
    expect(headline()).toBe(RUNS)
    finish()
    await wait(5_000)
    expect(headline()).toBe('36 kWh from the grid.')
    expect(page()).toContain('20 Dec 2026, 11:01')
    await wait(3_600_000)
    expect(requests()).toHaveLength(5)
    expect(
      requests()
        .slice(1)
        .every(([period]) => period === 'month'),
    ).toBe(true)
  })

  it.each<[string, Partial<typeof home.status>, string]>([
    ['Home Assistant does not answer', { state: 'offline' }, 'No data for these dates'],
    ['dates failed', { failedDates: ['2026-12-03'], state: 'collecting' }, '1 day could not be'],
    ['the import found nothing', { state: 'collecting', lastImport: 'x' }, 'No data for these'],
  ])('shows it and stops when %s', async (_, status, words) => {
    await show()
    if (status.lastImport) finish([])
    else Object.assign(home.status, status)
    await wait(5_000)
    expect(page()).toContain(words)
    expect(headline()).toBe('No data for these dates')
    await wait(60_000)
    expect(requests()).toHaveLength(2)
  })

  it('shows the way back from a pause that began in another window', async () => {
    home.status.lastImport = '2026-12-20T02:15:00.000Z'
    await show()
    expect(has('Pause collection')).toBe(true)
    home.status.state = 'paused'
    await wait(5_000)
    expect(state()).toBe('Paused')
    expect(has('Resume collection')).toBe(true)
  })

  it('goes on after a try without an answer, and shows no error', async () => {
    await show()
    api.recap.mockRejectedValueOnce(new Error('No answer'))
    await wait(5_000)
    expect(page()).not.toContain('No answer')
    finish()
    await wait(5_000)
    expect(headline()).toBe('36 kWh from the grid.')
  })

  it('never loads the demo again', async () => {
    await show({ demo: true })
    await wait(60_000)
    expect(requests()).toHaveLength(1)
  })

  it('stops when the wizard takes its place, also during a request', async () => {
    await show()
    const late = Promise.withResolvers<Recap>()
    api.recap.mockReturnValueOnce(late.promise)
    await wait(5_000)
    expect(requests()).toHaveLength(2)
    const wizard = document.createElement('h1')
    root.replaceChildren(wizard)
    late.resolve(reply('week', ''))
    await wait(60_000)
    expect(requests()).toHaveLength(2)
    expect([...root.childNodes]).toEqual([wizard])
  })

  it('stops when the wizard takes its place between two requests', async () => {
    await show()
    root.replaceChildren()
    await wait(60_000)
    expect(requests()).toHaveLength(1)
  })
})

describe('a new reply', () => {
  it('leaves the focus and the page alone while the import runs', async () => {
    await show()
    const title = root.querySelector('h1')!
    title.focus()
    focused.mockClear()
    // Some days are there before the import is done.
    home.facts = facts.slice(4)
    home.status.state = 'collecting'
    await wait(20_000)
    expect(state()).toBe('Collecting')
    expect(root.querySelector('h1')).toBe(title)
    expect(document.activeElement).toBe(title)
    expect(focused).not.toHaveBeenCalled()
    expect(spoken).toEqual([])
  })

  it('is told once to a screen reader, when the import is done', async () => {
    await show()
    await wait(20_000)
    expect(spoken).toEqual([])
    finish()
    await wait(60_000)
    expect(spoken).toEqual(['Grid electricity. 36 kWh from the grid. 14–19 Dec 2026'])
  })

  it.each(['#pause', '#period-week', 'h1', '#theme'])('keeps the focus on %s', async (part) => {
    await show()
    root.querySelector<HTMLElement>(part)!.focus()
    finish()
    await wait(5_000)
    expect(headline()).toBe('36 kWh from the grid.')
    expect(document.activeElement).toBe(root.querySelector(part))
  })

  it('keeps the focus on the way to the setup', async () => {
    home.status.review = ['sensor.fictional']
    await show({}, () => {})
    button('Choose in the setup').focus()
    finish()
    await wait(5_000)
    expect(document.activeElement).toBe(button('Choose in the setup'))
  })

  it('takes no focus when nothing has it', async () => {
    await show()
    finish()
    await wait(5_000)
    expect(headline()).toBe('36 kWh from the grid.')
    expect(focused).not.toHaveBeenCalled()
  })

  it('does not scroll back to a control that is out of sight', async () => {
    await show()
    const pause = button('Pause collection')
    pause.focus()
    pause.getBoundingClientRect = () => new DOMRect(0, -500, 10, 10)
    const focus = vi.spyOn(HTMLElement.prototype, 'focus')
    finish()
    await wait(5_000)
    expect(focus.mock.calls).toEqual([[{ preventScroll: true }]])
    focus.mockRestore()
  })

  it('after a resume changes only the status, and says nothing', async () => {
    finish()
    await show()
    await tap('Pause collection')
    api.pause.mockImplementationOnce(async () => void (home.status.state = 'connecting'))
    button('Resume collection').focus()
    await tap('Resume collection')
    expect(state()).toBe('Connecting to Home Assistant…')
    const own = button('Pause collection')
    expect(document.activeElement).toBe(own)
    await wait(0)
    spoken.length = 0
    finish()
    home.status.lastImport = '2026-12-20T10:07:00.000Z'
    await wait(5_000)
    expect(state()).toBe('Collecting')
    expect(page()).toContain('20 Dec 2026, 11:07')
    expect(button('Pause collection')).toBe(own)
    expect(spoken).toEqual([])
    await wait(60_000)
    expect(requests()).toHaveLength(4)
  })

  it('leaves the open list of failed dates open', async () => {
    finish()
    Object.assign(home.status, { state: 'connecting', failedDates: ['2026-12-03'] })
    await show()
    const list = root.querySelector('details')!
    list.open = true
    home.status.state = 'collecting'
    await wait(5_000)
    expect(state()).toBe('Collecting')
    expect(root.querySelector('details')).toBe(list)
  })

  it('says once that the first day is collected, before the period has one', async () => {
    await show({ today: '2026-12-21' })
    expect(headline()).toBe('No completed day yet')
    home.status.state = 'collecting'
    await wait(60_000)
    expect(headline()).toBe('Collecting…')
    expect(spoken).toEqual(['Grid electricity. Collecting… From 21 Dec 2026'])
  })

  it('shows a device that needs a new choice while the import runs', async () => {
    await show()
    Object.assign(home.status, { state: 'collecting', review: ['sensor.fictional'] })
    await wait(5_000)
    expect(page()).toContain('1 device needs a new choice')
    expect(headline()).toBe(RUNS)
    expect(spoken).toEqual([])
  })
})

describe('the owner comes first', () => {
  it('keeps an open question, and looks again after it', async () => {
    await show()
    await tap('Reset everything…')
    root.querySelector<HTMLInputElement>('#sure')!.click()
    const question = confirm()
    finish()
    await wait(60_000)
    expect(question).not.toBeNull()
    expect(confirm()).toBe(question)
    expect(button('Delete everything').disabled).toBe(false)
    expect(requests()).toHaveLength(1)
    await tap('Keep everything')
    await wait(5_000)
    expect(headline()).toBe('36 kWh from the grid.')
  })

  it('drops a reply that finds a question open', async () => {
    await show()
    const late = Promise.withResolvers<Recap>()
    api.recap.mockReturnValueOnce(late.promise)
    await wait(5_000)
    await tap('Delete Grid electricity…')
    const question = confirm()
    finish()
    late.resolve(reply('week', ''))
    await wait(1)
    expect(confirm()).toBe(question)
    expect(document.activeElement).toBe(question)
  })

  it('does not load beside an action', async () => {
    await show()
    const answer = Promise.withResolvers<void>()
    api.pause.mockReturnValueOnce(answer.promise)
    await tap('Pause collection')
    await wait(60_000)
    expect(requests()).toHaveLength(1)
    home.status.state = 'paused'
    answer.resolve()
    await wait(60_000)
    expect(requests()).toHaveLength(2)
    expect(state()).toBe('Paused')
  })

  it('drops a reply that comes during an action', async () => {
    await show()
    const [late, answer] = [Promise.withResolvers<Recap>(), Promise.withResolvers<void>()]
    api.recap.mockReturnValueOnce(late.promise)
    await wait(5_000)
    api.pause.mockReturnValueOnce(answer.promise)
    await tap('Pause collection')
    finish()
    late.resolve(reply('week', ''))
    await wait(1)
    expect(headline()).toBe(RUNS)
    answer.resolve()
    await wait(1)
    expect(headline()).toBe('36 kWh from the grid.')
  })

  it('does not load beside another load, and follows only the last view', async () => {
    await show()
    const slow = Promise.withResolvers<Recap>()
    api.recap.mockReturnValueOnce(slow.promise)
    await tap('Year')
    await wait(60_000)
    expect(requests()).toHaveLength(2)
    slow.resolve(reply('year', ''))
    await wait(5_000)
    expect(requests().slice(2)).toEqual([['year', '']])
  })

  it('drops a reply that is older than the wish of the owner', async () => {
    await show()
    const late = Promise.withResolvers<Recap>()
    api.recap.mockReturnValueOnce(late.promise)
    await wait(5_000)
    await tap('Month')
    finish()
    late.resolve(reply('week', ''))
    await wait(1)
    expect(root.querySelector('#period-month')!.getAttribute('aria-pressed')).toBe('true')
    expect(headline()).toBe(RUNS)
    await wait(5_000)
    expect(headline()).toBe('36 kWh from the grid.')
    await wait(60_000)
    expect(requests()).toHaveLength(4)
  })

  it('keeps an error of an action or of a load, which would otherwise be said again', async () => {
    await show()
    api.pause.mockRejectedValueOnce(new Error('No pause'))
    await tap('Pause collection')
    const alert = root.querySelector('[role=alert]')
    finish()
    await wait(60_000)
    expect(root.querySelector('[role=alert]')).toBe(alert)
    api.recap.mockRejectedValueOnce(new Error('No answer'))
    await tap('Month')
    const other = root.querySelector('[role=alert]')
    await wait(60_000)
    expect(root.querySelector('[role=alert]')).toBe(other)
    await tap('Try again')
    expect(headline()).toBe('36 kWh from the grid.')
    expect(has('Try again')).toBe(false)
  })

  it('waits while the owner reads the note of a deletion', async () => {
    await show()
    await tap('Office air')
    await tap('Delete Office air…')
    await tap('Delete Office air')
    const note = root.querySelector('#note')
    expect(document.activeElement).toBe(note)
    finish()
    await wait(60_000)
    expect(root.querySelector('#note')).toBe(note)
    button('Week').focus()
    await wait(5_000)
    expect(headline()).toBe('36 kWh from the grid.')
    expect(page()).toContain('Office air is deleted.')
  })
})
