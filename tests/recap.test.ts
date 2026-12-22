// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import {
  activeStory,
  api,
  button,
  cell,
  click,
  dates,
  fact,
  has,
  headline,
  home,
  open,
  page,
  press,
  pressed,
  reply,
  root,
  settle,
  stories,
  text,
} from './fake-recap.ts'

const office = 'presence:Office'
const hours = (from: string, to: string, value = 5) =>
  dates(from, to).map((date) => fact(office, date, value * 3600))
const doorbell = (from: string, to: string, value: number) =>
  dates(from, to).map((date) => fact('doorbell', date, value))
const requests = () => api.recap.mock.calls

/** A home with presence since December 2021, and a doorbell. */
const usual = {
  ids: ['doorbell', office],
  facts: [...hours('2021-12-01', '2026-12-19'), ...doorbell('2026-11-01', '2026-12-19', 1)],
}
const openOffice = async (setup?: () => void) => {
  await open(usual, setup)
  click('Office presence')
}
const status = () => text(root.querySelector('[role=status]'))
const focused = () => document.activeElement

describe('periods', () => {
  it('Changing periods keeps the selected story', async () => {
    await openOffice()
    click('Year')
    expect(activeStory()).toBe('Office presence')
    await settle()
    expect(activeStory()).toBe('Office presence')
    expect(headline()).toMatch(/^Office clocked 1,765 hours/)
  })

  it('Missing years cannot render as zero', async () => {
    await openOffice()
    click('See the numbers ↓')
    await press('Decade')
    expect(cell('2020').textContent).toContain('No data')
    expect(cell('2021').textContent).toMatch(/155 hours.+Partial/)
    expect(cell('2022').textContent).toBe('1,825 hours')
  })

  it('opens the current week, and shows the exact dates of every period', async () => {
    await openOffice()
    expect(requests()).toEqual([['week', '']])
    const shown: Record<string, string> = {
      Week: '14–19 Dec 2026',
      Month: '1–19 Dec 2026',
      Quarter: '1 Oct – 19 Dec 2026',
      Year: '1 Jan – 19 Dec 2026',
      Decade: '1 Jan 2020 – 19 Dec 2026',
    }
    for (const [name, range] of Object.entries(shown)) {
      await press(name)
      expect(pressed('Period')).toBe(name)
      expect(page()).toContain(range)
    }
  })

  it('goes to the adjacent periods with the anchors of the reply', async () => {
    await openOffice()
    expect(button('Next week →').disabled).toBe(true)
    await press('← Previous week')
    expect(page()).toContain('7–13 Dec 2026')
    await press('Next week →')
    expect(page()).toContain('14–19 Dec 2026')
    expect(requests().map(([, anchor]) => anchor)).toEqual(['', '2026-12-13', ''])
  })

  it('keeps the date that the owner looks at when the period changes', async () => {
    await openOffice()
    await press('Year')
    await press('← Previous year')
    await press('Month')
    expect(page()).toContain('1–31 Dec 2025')
  })

  it('never keeps a date after today', async () => {
    home.today = '2026-12-10'
    await openOffice()
    api.recap.mockImplementation(async (period, anchor) => ({
      ...reply(period, anchor),
      next: '2026-12-30',
    }))
    await press('Month')
    await press('Next month →')
    expect(requests().at(-1)).toEqual(['month', ''])
  })

  it('keeps the chart open, the story and the theme across dates', async () => {
    await openOffice()
    click('See the numbers ↓')
    await press('← Previous week')
    expect(has('Hide the numbers ↑')).toBe(true)
    expect(root.querySelector('table')).not.toBeNull()
    expect(activeStory()).toBe('Office presence')
  })

  it('keeps the focus on the period, and moves it off a button that has no use now', async () => {
    await openOffice()
    button('Year').focus()
    await press('Year')
    expect(focused()).toBe(button('Year'))
    await press('← Previous year')
    button('Next year →').focus()
    await press('Next year →')
    expect(focused()?.tagName).toBe('H1')
  })
})

describe('a reply', () => {
  it('to an older request is discarded', async () => {
    await openOffice()
    const old = Promise.withResolvers<ReturnType<typeof reply>>()
    api.recap.mockReturnValueOnce(old.promise)
    click('Year')
    await press('Month')
    old.resolve(reply('year', ''))
    await settle()
    expect(pressed('Period')).toBe('Month')
    expect(page()).toContain('1–19 Dec 2026')
  })

  it('that fails to an older request is discarded too', async () => {
    await openOffice()
    const old = Promise.withResolvers<ReturnType<typeof reply>>()
    api.recap.mockReturnValueOnce(old.promise)
    click('Year')
    await press('Month')
    old.reject(new Error('Too late'))
    await settle()
    expect(page()).not.toContain('Too late')
  })

  it('that is on its way leaves the old recap on the page, marked as loading', async () => {
    await openOffice()
    expect(root.querySelector('[aria-busy=true]')).toBeNull()
    api.recap.mockReturnValueOnce(new Promise(() => {}))
    click('Year')
    expect(root.querySelector('[aria-busy=true]')).not.toBeNull()
    expect(page()).toContain('Loading…')
    expect(status()).toContain('Loading')
    expect(page()).toContain('14–19 Dec 2026')
  })

  it('that fails keeps the old recap, with a retry', async () => {
    await openOffice()
    api.recap.mockRejectedValueOnce(new Error('No answer'))
    await press('Year')
    expect(text(root.querySelector('[role=alert]'))).toContain('No answer')
    expect(headline()).toMatch(/^Office clocked 30 hours/)
    await press('Try again')
    expect(root.querySelector('[role=alert]')).toBeNull()
    expect(page()).toContain('1 Jan – 19 Dec 2026')
  })

  it('that fails at first shows the error, with a retry', async () => {
    api.recap.mockRejectedValueOnce(new Error('No answer'))
    await openOffice().catch(() => {})
    expect(page()).toContain('No answer')
    await press('Try again')
    expect(stories()).toEqual(['Doorbell', 'Office presence'].sort().reverse())
  })

  it('comes only after an action of the owner', async () => {
    vi.useFakeTimers()
    try {
      const opening = openOffice()
      await vi.advanceTimersByTimeAsync(1)
      await opening
      await vi.advanceTimersByTimeAsync(3 * 86_400_000)
      expect(requests()).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('before the first completed day', () => {
  it('shows Collecting, and leads to the previous period', async () => {
    home.today = '2026-12-21'
    await openOffice()
    expect(headline()).toMatch(/^Collecting/)
    expect(page()).not.toMatch(/No data|0 hours/)
    await press('See the previous week')
    expect(page()).toContain('14–20 Dec 2026')
    expect(activeStory()).toBe('Office presence')
  })

  it('does not say Collecting during a pause', async () => {
    home.today = '2026-12-21'
    home.status.state = 'paused'
    await openOffice()
    expect(headline()).toBe('No completed day yet')
    expect(page()).not.toMatch(/Collecting|tomorrow/)
  })

  it.each(['connecting', 'offline', 'idle'] as const)(
    'does not say Collecting while %s',
    async (state) => {
      home.today = '2026-12-21'
      home.status.state = state
      await openOffice()
      expect(headline()).toBe('No completed day yet')
      expect(page()).not.toContain('tomorrow')
    },
  )

  it('does not say Collecting for a removed story', async () => {
    await openOffice()
    home.ids = ['doorbell']
    api.recap.mockImplementation(async () => reply('week', '2026-12-14'))
    api.recap.mockResolvedValueOnce({ ...reply('month', ''), to: null, stories: [] })
    await press('Month')
    expect(activeStory()).toBe('Office presence')
    expect(headline()).toBe('No completed day yet')
    click('Doorbell')
    expect(headline()).toMatch(/^Collecting/)
  })
})

describe('stories', () => {
  it('follow the order of the reply, with the chosen ones without data last', async () => {
    await open({ ids: ['air:Attic', 'doorbell', office], facts: usual.facts })
    expect(stories()).toEqual(['Office presence', 'Doorbell', 'Attic air'])
    click('Attic air')
    expect(headline()).toBe('No data for these dates')
    expect(page()).not.toMatch(/\b0\b/)
  })

  it('stay selected without data in the new period', async () => {
    await openOffice()
    click('Doorbell')
    await press('Year')
    await press('← Previous year')
    expect(activeStory()).toBe('Doorbell')
    expect(headline()).toBe('No data for these dates')
    await press('Next year →')
    expect(headline()).toBe('49 rings at the door.')
  })

  it('stay selected when the service no longer names them', async () => {
    await openOffice()
    home.ids = ['doorbell']
    home.facts = home.facts.filter((f) => f.metric === 'doorbell')
    await press('Year')
    expect(activeStory()).toBe('Office presence')
    expect(headline()).toBe('No data for these dates')
  })

  it('keep the first one selected when a new period changes the order', async () => {
    await open({
      ids: ['doorbell', office],
      facts: [...hours('2026-12-07', '2026-12-13'), ...doorbell('2026-12-07', '2026-12-19', 1)],
    })
    expect(activeStory()).toBe('Doorbell')
    await press('← Previous week')
    expect(stories()[0]).toBe('Office presence')
    expect(activeStory()).toBe('Doorbell')
  })

  it('of an earlier setup are separate, and return to the present one without data', async () => {
    const earlier = hours('2026-12-14', '2026-12-15').map((f) => ({ ...f, numerator: 7200 }))
    const later = hours('2026-12-16', '2026-12-19').map((f) => ({ ...f, mappingVersion: 2 }))
    await open({ ids: [office], facts: [...earlier, ...later] })
    const old = 'Office presence (earlier setup, version 1)'
    expect(stories()).toEqual(['Office presence', old])
    click(old)
    expect(headline()).toMatch(/^Office clocked 4 hours/)
    api.recap.mockImplementationOnce(async () => {
      const recap = reply('month', '')
      return { ...recap, stories: recap.stories.slice(0, 1) }
    })
    await press('Month')
    expect(activeStory()).toBe('Office presence')
  })

  it('of an earlier setup give their place to the same story, not to the first one', async () => {
    const [old, present] = [
      doorbell('2026-12-14', '2026-12-15', 1),
      hours('2026-12-14', '2026-12-19'),
    ]
    const later = doorbell('2026-12-16', '2026-12-19', 1).map((f) => ({ ...f, mappingVersion: 2 }))
    await open({ ids: [office, 'doorbell'], facts: [...present, ...old, ...later] })
    click('Doorbell (earlier setup, version 1)')
    await press('← Previous week')
    expect(activeStory()).toBe('Doorbell')
    await press('Next week →')
    expect(activeStory()).toBe('Doorbell (earlier setup, version 1)')
  })

  it('show an empty page without any story, with a way to the setup', async () => {
    const setup = vi.fn()
    await open({}, setup)
    expect(headline()).toBe('No story is selected.')
    click('Change setup')
    expect(setup).toHaveBeenCalledOnce()
  })

  it('that were removed stay on the page, also when their days are in another period', async () => {
    await open({ ids: ['doorbell'], facts: hours('2026-11-02', '2026-11-08') })
    expect(stories()).toEqual(['Doorbell', 'Office presence'])
    click('Office presence')
    expect(headline()).toBe('No data for these dates')
    await press('Year')
    expect(headline()).toMatch(/^Office clocked 35 hours/)
  })

  it('show no stored days when none of a story are left', async () => {
    const setup = vi.fn()
    await open({}, setup)
    expect(headline()).toBe('No story is selected.')
    expect(page()).not.toContain('Stored days exist')
    click('Choose stories')
    expect(setup).toHaveBeenCalledOnce()
  })
})

describe('the theme', () => {
  const choose = (value: string) => {
    const select = root.querySelector<HTMLSelectElement>('#theme')!
    select.value = value
    select.dispatchEvent(new Event('change', { bubbles: true }))
  }
  const data = () => document.documentElement.getAttribute('data-theme')

  it('has the system, light and dark palette, and is kept', async () => {
    await openOffice()
    const select = root.querySelector<HTMLSelectElement>('#theme')!
    expect([...select.options].map((o) => o.text)).toEqual(['System', 'Light', 'Dark'])
    expect([select.value, data()]).toEqual(['system', null])
    for (const theme of ['light', 'dark']) {
      choose(theme)
      expect(data()).toBe(theme)
      await press('Month')
      expect(root.querySelector<HTMLSelectElement>('#theme')!.value).toBe(theme)
    }
    document.documentElement.removeAttribute('data-theme')
    await open()
    expect(data()).toBe('dark')
    choose('system')
    expect(data()).toBeNull()
    await open()
    expect(data()).toBeNull()
  })

  it('works without a storage', async () => {
    const blocked = () => {
      throw new DOMException('Blocked', 'SecurityError')
    }
    vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked })
    try {
      await openOffice()
      choose('dark')
      expect(data()).toBe('dark')
      await open()
      expect(root.querySelector<HTMLSelectElement>('#theme')!.value).toBe('dark')
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('the page', () => {
  it('names every control and group', async () => {
    await openOffice()
    click('See the numbers ↓')
    for (const node of root.querySelectorAll('button, [role=option]'))
      expect(node.getAttribute('aria-label') ?? text(node)).not.toBe('')
    for (const node of root.querySelectorAll('select, input'))
      expect((node as HTMLSelectElement).labels).toHaveLength(1)
    const ids = [...root.querySelectorAll('[id]')].map((n) => n.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(root.querySelectorAll('h1')).toHaveLength(1)
  })

  it('has no inline style, which the content security policy refuses', async () => {
    await openOffice()
    click('See the numbers ↓')
    expect(root.querySelector('[style], style')).toBeNull()
  })

  it('reads text of the home as text', async () => {
    const id = 'presence:<img src=x>'
    await open({ ids: [id], facts: [fact(id, '2026-12-15', 3600)] })
    click('See the numbers ↓')
    expect(root.querySelector('img')).toBeNull()
    expect(headline()).toContain('<img src=x>')
  })
})
