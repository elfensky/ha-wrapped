// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { needOf } from '../src/selection.ts'
import type { Status } from '../src/store.ts'
import { titleOf } from '../web/samples.ts'
import {
  activeStory,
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
  press,
  reply,
  root,
  settle,
  STORIES,
  stories,
  text,
} from './fake-recap.ts'

const night = { denominator: 6, validSeconds: 18_000, expectedSeconds: 18_000 }
const facts = dates('2026-12-14', '2026-12-19').flatMap((date) => [
  fact('grid', date, 6),
  fact('gridNight', date, 1, night),
  fact('air:Office', date, 60, { denominator: 80 }),
])
const usual = { ids: ['grid', 'gridNight', 'air:Office'], facts }
const focused = () => text(document.activeElement)
const alertText = () => text(root.querySelector('[role=alert]'))
const controls = () => root.querySelector('.controls')
const question = () => root.querySelector('#confirm')
const doubleClick = (name: string) =>
  button(name).dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }))

describe('the status', () => {
  const shown = async (change: Partial<Status>) => {
    Object.assign(home.status, change)
    await open(usual)
    return text(controls())
  }

  it.each<[Status['state'], RegExp]>([
    ['connecting', /StateConnecting to Home Assistant…/],
    ['collecting', /Collecting/],
    ['paused', /Paused/],
    ['offline', /Offline\. (?!.*Home Assistant).+can stay blank.+log of the service/],
    ['idle', /Collects nothing/],
  ])('says %s in words', async (state, words) => {
    expect(await shown({ state })).toMatch(words)
  })

  it('has the last check, the last import and the earliest date', async () => {
    const words = await shown({})
    expect(words).toContain('20 Dec 2026, 11:00')
    expect(words).toContain('20 Dec 2026, 03:15')
    expect(words).toContain('1 Mar 2024')
    expect(words).not.toContain('could not be imported')
  })

  it('says what never happened', async () => {
    const words = await shown({ lastCheck: null, lastImport: null, earliest: null })
    expect(words.match(/None yet/g)).toHaveLength(3)
  })

  it('names failed dates', async () => {
    expect(await shown({ failedDates: ['2026-12-03', '2026-12-04'] })).toMatch(
      /2 days could not be imported.*3 Dec 2026, 4 Dec 2026/,
    )
  })

  it('leads to the setup for devices under review', async () => {
    const setup = vi.fn()
    home.status.review = ['sensor.fictional']
    await open(usual, setup)
    expect(text(controls())).toMatch(/1 device needs a new choice: sensor\.fictional/)
    click('Choose in the setup')
    expect(setup).toHaveBeenCalledOnce()
  })
})

describe('a pause', () => {
  it('stops and resumes, and tells what stays blank', async () => {
    await open(usual)
    expect(page()).toMatch(/A day with a pause stays blank for good.+live/)
    button('Pause collection').focus()
    await press('Pause collection')
    expect(api.pause).toHaveBeenLastCalledWith(true)
    expect(text(controls())).toMatch(/Paused/)
    expect(focused()).toBe('Resume collection')
    expect(text(root.querySelector('[role=status]'))).toBe('Collection is paused.')
    await press('Resume collection')
    expect(api.pause).toHaveBeenLastCalledWith(false)
    expect(has('Pause collection')).toBe(true)
    expect(api.recap).toHaveBeenCalledTimes(3)
  })

  it('shows the new state also when the next reply fails', async () => {
    await open(usual)
    for (const [name, words] of [
      ['Pause collection', /StatePaused/],
      ['Resume collection', /StateConnecting to Home Assistant…/],
    ] as const) {
      api.recap.mockRejectedValueOnce(new Error('No answer'))
      await press(name)
      expect(alertText()).toContain('No answer')
      expect(text(controls())).toMatch(words)
      expect(has(name)).toBe(false)
    }
  })

  it('runs once, and shows a failure', async () => {
    await open(usual)
    const answer = Promise.withResolvers<void>()
    api.pause.mockReturnValueOnce(answer.promise)
    click('Pause collection')
    click('Pause collection')
    expect(api.pause).toHaveBeenCalledOnce()
    answer.reject(new Error('No answer'))
    await settle()
    expect(alertText()).toContain('No answer')
    expect(has('Pause collection')).toBe(true)
  })

  it('has no use while nothing is collected', async () => {
    home.status.state = 'idle'
    await open(usual)
    expect(page()).not.toContain('Pause collection')
  })

  it('keeps the period to which the owner went meanwhile', async () => {
    await open(usual)
    const answer = Promise.withResolvers<void>()
    api.pause.mockReturnValueOnce(answer.promise)
    click('Pause collection')
    await press('Month')
    answer.resolve()
    await settle()
    expect(page()).toContain('1–19 Dec 2026')
  })
})

describe('the deletion of a story', () => {
  it('needs a second step that names the story and the consequences', async () => {
    await open(usual)
    click('Office air')
    click('Delete Office air…')
    expect(api.deleteStories).not.toHaveBeenCalled()
    expect(text(question())).toContain('Delete Office air?')
    expect(text(question())).toMatch(/all its days.+earlier setups/)
    expect(text(question())).toContain('cannot be undone')
    expect(document.activeElement).toBe(question())
    click('Keep it')
    expect(question()).toBeNull()
    expect(focused()).toBe('Delete Office air…')
  })

  it('removes the story, and lets the setup start it again', async () => {
    const setup = vi.fn()
    await open(usual, setup)
    click('Office air')
    click('Delete Office air…')
    await press('Delete Office air')
    expect(api.deleteStories).toHaveBeenCalledExactlyOnceWith(['air:Office'])
    expect(stories()).toEqual(['Grid electricity', 'Overnight grid share'])
    expect(activeStory()).toBe('Grid electricity')
    expect(focused()).toContain('Office air is deleted.')
    expect(focused()).toContain(
      'You can choose it again in the setup. It then starts at once, unless collection is paused.',
    )
    click('Set it up again')
    expect(setup).toHaveBeenCalledOnce()
  })

  it('does not show the story again when the next reply fails', async () => {
    await open(usual)
    click('Office air')
    click('Delete Office air…')
    api.recap.mockRejectedValueOnce(new Error('No answer'))
    await press('Delete Office air')
    expect(alertText()).toContain('No answer')
    expect(stories()).toEqual(['Grid electricity', 'Overnight grid share'])
  })

  it('names the stories that keep the shared days', async () => {
    await open(usual)
    click('Delete Grid electricity…')
    expect(text(question())).toMatch(/Overnight grid share.+stay/)
    click('Office air')
    click('Delete Office air…')
    expect(text(question())).not.toContain('stay')
  })

  it('of an earlier setup deletes the whole story, and says its plain name', async () => {
    const [old, later] = [facts.slice(0, 3), facts.slice(3)]
    const next = later.map((f) => ({ ...f, mappingVersion: 2 }))
    await open({ ids: ['air:Office'], facts: [...old, ...next] })
    click('Office air (earlier setup, version 1)')
    click('Delete Office air…')
    await press('Delete Office air')
    expect(api.deleteStories).toHaveBeenCalledWith(['air:Office'])
  })

  const doorbell = dates('2026-12-14', '2026-12-19').map((date) => fact('doorbell', date, 0))
  const flap = facts.map((f) => ({ ...f, metric: f.metric.replace('grid', 'flap') }))
  it.each([
    ['Grid electricity', 'Overnight grid share', facts.slice()],
    ['Overnight grid share', 'Grid electricity', facts.slice()],
    ['Pet flap', 'Overnight flap share', flap],
    ['Overnight flap share', 'Pet flap', flap],
    ['Doorbell', 'Quiet doorbell days', doorbell],
    ['Quiet doorbell days', 'Doorbell', doorbell],
  ])('of a removed %s also deletes and names %s', async (name, other, stored) => {
    await open({
      ids: ['air:Office'],
      facts: [...stored, ...facts.filter((f) => f.metric === 'air:Office')],
    })
    click(name)
    click(`Delete ${name}…`)
    expect(text(question())).toMatch(new RegExp(`deletes the days of ${other}`))
    await press(`Delete ${name}`)
    expect(stories()).toEqual(['Office air'])
    expect(api.deleteStories).toHaveBeenCalledOnce()
    expect(text(root.querySelector('#note'))).toContain(other)
    expect(new Set(home.facts.map((f) => f.metric))).toEqual(new Set(['air:Office']))
  })

  it('takes the other lost story off the page also when the next reply fails', async () => {
    await open({ ids: ['air:Office'], facts })
    click('Overnight grid share')
    click('Delete Overnight grid share…')
    api.recap.mockRejectedValueOnce(new Error('No answer'))
    await press('Delete Overnight grid share')
    expect(stories()).toEqual(['Office air'])
  })

  it('of two stories says how to choose both again', async () => {
    await open({ ids: ['air:Office'], facts }, () => {})
    click('Overnight grid share')
    click('Delete Overnight grid share…')
    await press('Delete Overnight grid share')
    expect(text(root.querySelector('#note'))).toContain(
      'Overnight grid share and Grid electricity are deleted.You can choose them again in the setup. They then start at once, unless collection is paused.',
    )
  })

  it('names a removed story whose days are all in another period', async () => {
    const earlier = dates('2026-11-02', '2026-11-08').flatMap((date) => [
      fact('grid', date, 6),
      fact('gridNight', date, 1, night),
    ])
    await open({ ids: ['grid'], facts: [...earlier, fact('grid', '2026-12-15', 6)] })
    click('Delete Grid electricity…')
    expect(text(question())).toContain('deletes the days of Overnight grid share')
    await press('Delete Grid electricity')
    expect(home.facts).toEqual([])
    expect(headline()).toBe('No story is selected.')
  })

  it('that fails keeps every story, the question and the error', async () => {
    await open({ ids: ['air:Office'], facts })
    click('Overnight grid share')
    click('Delete Overnight grid share…')
    api.deleteStories.mockRejectedValue(new Error('No answer'))
    await press('Delete Overnight grid share')
    expect(api.deleteStories).toHaveBeenCalledExactlyOnceWith(['gridNight', 'grid'])
    expect(alertText()).toContain('No answer')
    expect(text(question())).toContain('deletes the days of Grid electricity')
    expect(stories()).toEqual(['Grid electricity', 'Overnight grid share', 'Office air'])
    expect(home.facts).toHaveLength(facts.length)
  })

  it('of the last stored days leaves no word of stored days, also before the next reply', async () => {
    await open({ ids: [], facts: facts.filter((f) => f.metric === 'air:Office') })
    click('Delete Office air…')
    const next = Promise.withResolvers<never>()
    api.recap.mockReturnValueOnce(next.promise)
    await press('Delete Office air')
    expect(headline()).toBe('No story is selected.')
    expect(page()).not.toContain('Stored days exist')
    next.reject(new Error('No answer'))
    await settle()
    expect(alertText()).toContain('No answer')
    expect(page()).not.toContain('Stored days exist')
  })

  const pairs = STORIES.flatMap((a, i) => STORIES.slice(i + 1).map((b) => [a, b] as const))
  const metricsOf = (ids: readonly string[]) => new Set(ids.flatMap((id) => needOf(id).facts))
  it.each(pairs)('of %s or %s leaves the same on the page as in the store', async (...pair) => {
    const stored = [...metricsOf(pair)].map((metric) => fact(metric, '2026-11-02', 1, night))
    for (const ids of [[], [pair[0]], [pair[1]], [...pair]])
      for (const target of pair) {
        await open({ ids, facts: stored })
        const name = titleOf(target)
        // A chosen story reads all days of this one, so this one has none of its own.
        if (!has(name)) continue
        click(name)
        click(`Delete ${name}…`)
        const before = stories()
        const words = text(question())
        // The page must be right without the next reply.
        api.recap.mockRejectedValueOnce(new Error('No answer'))
        await press(`Delete ${name}`)
        const { ids: chosen, removed } = reply('week', '')
        expect(stories().sort()).toEqual([...chosen, ...removed].map(titleOf).sort())
        for (const gone of before.filter((s) => s !== name && !stories().includes(s)))
          expect(words).toContain(gone)
        expect(new Set(home.facts.map((f) => f.metric))).toEqual(metricsOf([...chosen, ...removed]))
      }
  })

  it('names no other story whose days a chosen story keeps', async () => {
    await open({ ids: ['grid', 'air:Office'], facts })
    click('Overnight grid share')
    click('Delete Overnight grid share…')
    expect(text(question())).not.toContain('deletes the days of')
    expect(text(question())).toMatch(/Grid electricity.+stay/)
    await press('Delete Overnight grid share')
    expect(stories()).toEqual(['Grid electricity', 'Office air'])
    expect(headline()).toBe('36 kWh from the grid.')
  })

  it('ignores the second click of a double click', async () => {
    await open(usual)
    click('Delete Grid electricity…')
    doubleClick('Delete Grid electricity')
    expect(api.deleteStories).not.toHaveBeenCalled()
    expect(question()).not.toBeNull()
  })

  it('that fails keeps the story and the question', async () => {
    await open(usual)
    click('Delete Grid electricity…')
    api.deleteStories.mockRejectedValueOnce(new Error('No answer'))
    await press('Delete Grid electricity')
    expect(alertText()).toContain('No answer')
    expect(stories()).toHaveLength(3)
    expect(question()).not.toBeNull()
  })

  it('is no longer asked after the owner chose another story or period', async () => {
    await open(usual)
    click('Delete Grid electricity…')
    click('Office air')
    expect(question()).toBeNull()
    click('Delete Office air…')
    await press('Month')
    expect(question()).toBeNull()
  })

  it('keeps a story that the owner chose meanwhile', async () => {
    await open(usual)
    click('Delete Grid electricity…')
    const answer = Promise.withResolvers<void>()
    api.deleteStories.mockReturnValueOnce(answer.promise)
    click('Delete Grid electricity')
    click('Office air')
    answer.resolve()
    await settle()
    expect(activeStory()).toBe('Office air')
  })

  it('is no longer asked after the way to the previous period', async () => {
    await open({ ...usual, today: '2026-12-21' })
    click('Reset everything…')
    await press('See the previous week')
    expect(question()).toBeNull()
  })

  it('leaves an empty page after the last story', async () => {
    await open({ ids: ['grid'], facts: facts.filter((f) => f.metric === 'grid') })
    click('Delete Grid electricity…')
    await press('Delete Grid electricity')
    expect(headline()).toBe('No story is selected.')
    expect(page()).toContain('Grid electricity is deleted.')
  })
})

describe('a reset', () => {
  const sure = () => root.querySelector<HTMLInputElement>('#sure')!

  it('needs a checkbox, deletes everything and opens the setup', async () => {
    const setup = vi.fn()
    await open(usual, setup)
    click('Reset everything…')
    expect(text(question())).toMatch(/everything.+cannot be undone/i)
    expect(button('Delete everything').disabled).toBe(true)
    sure().focus()
    sure().click()
    expect(document.activeElement).toBe(sure())
    await press('Delete everything')
    expect(api.reset).toHaveBeenCalledOnce()
    expect(setup).toHaveBeenCalledOnce()
  })

  it('ignores the second click of a double click', async () => {
    await open(usual)
    click('Reset everything…')
    sure().click()
    doubleClick('Delete everything')
    expect(api.reset).not.toHaveBeenCalled()
  })

  it('that fails does not open the setup', async () => {
    const setup = vi.fn()
    await open(usual, setup)
    click('Reset everything…')
    sure().click()
    api.reset.mockRejectedValueOnce(new Error('No answer'))
    await press('Delete everything')
    expect(setup).not.toHaveBeenCalled()
    expect(alertText()).toContain('No answer')
  })
})

describe('demo mode', () => {
  it('is marked, and has no owner controls', async () => {
    await open({ ...usual, demo: true }, () => {})
    expect(page()).toContain('Fictional demo')
    expect(controls()).toBeNull()
    expect(page()).not.toMatch(/Pause|Delete|Reset|setup/)
    expect(root.querySelector('#theme')).not.toBeNull()
  })

  it('is not named outside of it', async () => {
    await open(usual)
    expect(page()).not.toContain('Fictional')
  })
})
