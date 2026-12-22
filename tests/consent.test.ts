// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Match } from '../src/catalogue.ts'
import { PATIENCE, previewRequest, type RequestPreview } from '../src/discovery.ts'
import {
  alertText,
  answered,
  api,
  approve,
  back,
  bell,
  button,
  buttons,
  choose,
  click,
  contact,
  plug,
  field,
  labels,
  idea,
  meter,
  mount,
  page,
  previewed,
  provider,
  roomless,
  root,
  save,
  savedMeter,
  secondProvider,
  settle,
  toDiscovery,
  turnOn,
  type,
  words,
} from './fake-page.ts'

describe('AI consent', () => {
  it('starts off, and sends nothing when it is turned on', async () => {
    await mount([savedMeter])
    toDiscovery()
    expect(field('Try AI discovery').checked).toBe(false)
    expect(buttons('Send')).toEqual([])
    field('Try AI discovery').click()
    expect(button('Send').disabled).toBe(true)
    expect(button('Review request').disabled).toBe(true)
    choose('Provider', 'Fictional model')
    await settle()
    expect(api.previewRequest).not.toHaveBeenCalled()
    expect(api.suggest).not.toHaveBeenCalled()
  })

  it('offers no request without a provider', async () => {
    await mount([savedMeter], { providers: [] })
    toDiscovery()
    field('Try AI discovery').click()
    expect(page()).toMatch(/no AI Task/)
    expect(buttons('Review request')).toEqual([])
    expect(buttons('Send')).toEqual([])
  })

  it('shows the complete request, and sends exactly that after approval', async () => {
    await mount([bell, savedMeter])
    await previewed()
    const request = await api.previewRequest.mock.results[0]!.value
    expect(api.previewRequest.mock.calls[0]!.slice(1)).toEqual(['Surprise me', provider.id])
    expect(root.querySelector('pre')!.textContent).toBe(request.instructions)
    expect(page()).toContain('Fictional model (ai_task.fictional)')
    expect(page()).toMatch(/cloud/)
    expect(page()).toMatch(/as you typed it/)
    expect(button('Send').disabled).toBe(true)
    approve()
    click('Send')
    await settle()
    expect(api.suggest).toHaveBeenCalledOnce()
    expect(api.suggest.mock.calls[0]![0]).toBe(request)
  })

  it.each<[string, () => Promise<Match[]>]>([
    ['an answer', async () => [idea('Look at the peaks')]],
    ['a failed call', () => Promise.reject(new Error('No answer'))],
  ])('needs a new review for the next request after %s', async (_, reply) => {
    await mount([savedMeter])
    api.suggest.mockImplementation(reply)
    await previewed()
    approve()
    click('Send')
    const unavailable = () => {
      expect(labels('I approve')).toEqual([])
      expect(buttons('Send')).toEqual([])
      expect(page()).toMatch(/approval is used.+review the request again/)
    }
    unavailable()
    await settle()
    unavailable()
    back()
    toDiscovery()
    unavailable()
    click('Review request')
    await settle()
    expect(page()).not.toMatch(/approval is used/)
    expect(field('I approve').checked).toBe(false)
    expect(button('Send').disabled).toBe(true)
    approve()
    click('Send')
    await settle()
    expect(api.suggest).toHaveBeenCalledTimes(2)
  })

  it('offers four prompts and own text', async () => {
    await mount([savedMeter])
    turnOn()
    for (const prompt of [
      'Surprise me',
      'Find wasted energy',
      'What about my cat?',
      'What could €30 unlock?',
    ]) {
      click(prompt)
      expect(button(prompt).getAttribute('aria-pressed')).toBe('true')
      click('Review request')
      await settle()
      expect(api.previewRequest.mock.lastCall![1]).toBe(prompt)
    }
    expect(field('Or ask your own question').maxLength).toBe(300)
    type('Or ask your own question', ' And the bell? ')
    expect(root.querySelector('.choice[aria-pressed=true]')).toBeNull()
    click('Review request')
    await settle()
    expect(api.previewRequest.mock.lastCall![1]).toBe('And the bell?')
    click('Surprise me')
    expect(field('Or ask your own question').value).toBe('')
  })

  const changes: [string, () => void][] = [
    ['the provider', () => choose('Provider', 'Second model')],
    ['the prompt', () => click('What about my cat?')],
    ['the own text', () => type('Or ask your own question', 'x')],
    [
      'a room',
      () => {
        click('Review matches →')
        type('Room of Desk air', 'Study')
        click('Use this room')
        back()
      },
    ],
    [
      'a role',
      () => {
        click('Review matches →')
        click('Yes, a pet flap')
        back()
      },
    ],
    [
      'the use of AI',
      () => {
        field('Try AI discovery').click()
        field('Try AI discovery').click()
      },
    ],
  ]
  const openHome = () => {
    const open = [roomless, contact].map((item) => ({ ...item, selected: true }))
    return mount([savedMeter, ...open], { providers: [provider, secondProvider] })
  }

  it.each(changes)(
    'clears the request and the approval after a change of %s',
    async (_, change) => {
      await openHome()
      await previewed()
      approve()
      expect(button('Send').disabled).toBe(false)
      change()
      expect(button('Send').disabled).toBe(true)
      expect(root.querySelector('pre')).toBeNull()
    },
  )

  it.each(changes)(
    'clears a sent request and its answer after a change of %s',
    async (_, change) => {
      await openHome()
      await answered(idea('An older idea'))
      expect(page()).toContain('An older idea')
      change()
      expect(button('Send').disabled).toBe(true)
      expect(root.querySelector('pre')).toBeNull()
      expect(page()).not.toMatch(/An older idea|approval is used/)
    },
  )

  it('keeps the request while the owner only looks at another step', async () => {
    await mount([savedMeter])
    await previewed()
    approve()
    back()
    toDiscovery()
    expect(button('Send').disabled).toBe(false)
  })

  it('discards an answer and a request that arrive after a change', async () => {
    await mount([savedMeter])
    const late = Promise.withResolvers<Match[]>()
    api.suggest.mockReturnValue(late.promise)
    await previewed()
    approve()
    click('Send')
    expect(page()).toContain('Waiting for an answer')
    click('What about my cat?')
    expect(page()).not.toContain('Waiting for an answer')
    click('Review request')
    click('Find wasted energy')
    late.resolve([idea('Too late')])
    await settle()
    // A late reply must not wait in the state for the next drawing either.
    back()
    toDiscovery()
    expect(page()).not.toContain('Too late')
    expect(root.querySelector('pre')).toBeNull()
  })

  it('keeps waiting for a new request when the reply to an older one arrives', async () => {
    await mount([savedMeter])
    turnOn()
    const [older, newer] = [1, 2].map(() => Promise.withResolvers<RequestPreview>())
    api.previewRequest.mockReturnValueOnce(older!.promise).mockReturnValueOnce(newer!.promise)
    click('Review request')
    click('Find wasted energy')
    click('Review request')
    older!.resolve(previewRequest([savedMeter], 'Surprise me', provider.id))
    await settle()
    expect(page()).toContain('Preparing the request')
    newer!.resolve(previewRequest([savedMeter], 'Find wasted energy', provider.id))
    await settle()
    expect(words(root.querySelector('pre'))).toContain('Find wasted energy')
    expect(page()).not.toContain('Preparing the request')
  })

  it('clears the request when the owner skips a device or uses it again', async () => {
    await mount([savedMeter, { ...plug, selected: true }])
    for (const action of ['Skip this device', 'Use it again']) {
      if (!root.querySelector('pre')) {
        toDiscovery()
        if (!field('Try AI discovery').checked) field('Try AI discovery').click()
        choose('Provider', 'Fictional model')
        click('Review request')
        await settle()
      }
      expect(root.querySelector('pre')).not.toBeNull()
      click('Review matches →')
      click(action)
      back()
      expect(root.querySelector('pre')).toBeNull()
      back()
    }
  })

  it('shows an answer that arrives after a visit to another step', async () => {
    await mount([savedMeter])
    const late = Promise.withResolvers<Match[]>()
    api.suggest.mockReturnValue(late.promise)
    await previewed()
    approve()
    click('Send')
    click('Review matches →')
    back()
    late.resolve([idea('Just in time')])
    await settle()
    expect(page()).toContain('Just in time')
  })

  it('selects no suggested story by itself', async () => {
    await mount([savedMeter])
    await answered(idea('Look at the peaks'))
    expect(field('Grid electricity').checked).toBe(false)
    field('Grid electricity').click()
    click('Review matches →')
    expect(field('Grid electricity').checked).toBe(true)
  })

  it('says that the offline list stays when no answer is usable', async () => {
    await mount([savedMeter])
    await answered({ ...idea('The local reason'), suggested: undefined })
    expect(page()).toMatch(/no usable answer in time.+offline list/)
    expect(root.querySelector('.reason')).toBeNull()
  })

  it('lists a missing story as an idea, and an open one with the local reason', async () => {
    await mount([{ ...meter, selected: true }])
    await answered(
      idea('Buy a flap', { id: 'flap', status: 'missing', aliases: [] }),
      idea('Watch the peaks', { status: 'confirm' }),
    )
    expect(words(root.querySelector('.ideas'))).toContain('Buy a flap')
    expect(words(root.querySelector('.ideas'))).not.toContain('Watch the peaks')
    expect(root.querySelector('.answer input')).toBeNull()
    const answer = words(root.querySelector('.answer'))
    expect(answer).toContain('Watch the peaks')
    expect(answer).toContain('Confirm that the energy meter measures grid import')
  })

  it('keeps the question when a call fails, and asks for approval again', async () => {
    await mount([savedMeter])
    turnOn()
    type('Or ask your own question', 'Mine')
    api.previewRequest.mockRejectedValueOnce(new Error('No preview'))
    click('Review request')
    await settle()
    expect(alertText()).toContain('No preview')
    expect(field('Or ask your own question').value).toBe('Mine')
    click('Review request')
    await settle()
    expect(alertText()).toBe('')
    approve()
    api.suggest.mockRejectedValueOnce(new Error('No answer'))
    click('Send')
    await settle()
    expect(alertText()).toContain('No answer')
    expect(alertText()).toContain('review the request again')
    expect(field('Or ask your own question').value).toBe('Mine')
  })

  it('neither uses nor announces an answer that arrives after the save', async () => {
    await mount([savedMeter], { ids: ['grid'] })
    const late = Promise.withResolvers<Match[]>()
    api.suggest.mockReturnValue(late.promise)
    await previewed()
    approve()
    click('Send')
    click('Review matches →')
    await save()
    const before = page()
    late.resolve([idea('Too late')])
    await settle()
    expect(page()).toBe(before)
  })
})

describe('the wait for the AI Task', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  const line = () => root.querySelector('.busy')
  const live = () => [...root.querySelectorAll('[role=status], [role=alert], [aria-live]')]
  const pass = (seconds: number) => vi.advanceTimersByTime(seconds * 1000)

  /** Sends a request, whose answer the test gives. */
  async function sent() {
    await mount([savedMeter])
    await previewed()
    approve()
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] })
    const answer = Promise.withResolvers<Match[]>()
    api.suggest.mockReturnValue(answer.promise)
    button('Send').focus()
    click('Send')
    return answer
  }

  it('shows a marker and says what happens while the page prepares the request', async () => {
    await mount([savedMeter])
    turnOn()
    click('Review request')
    expect(words(line())).toBe('Preparing the request…')
    expect(line()!.querySelector('.marker[aria-hidden=true]')).not.toBeNull()
    await settle()
    expect(line()).toBeNull()
  })

  it('names the provider, the seconds that passed and the limit', async () => {
    await sent()
    const text = (seconds: number) =>
      `Waiting for an answer from Fictional model. Seconds so far: ${seconds}. ` +
      `Wrapped stops waiting after ${PATIENCE / 1000} seconds.`
    expect(words(line())).toBe(text(0))
    expect(line()!.querySelector('.marker[aria-hidden=true]')).not.toBeNull()
    pass(1)
    expect(words(line())).toBe(text(1))
    pass(11)
    expect(words(line())).toBe(text(12))
  })

  it('keeps the focus, and changes no live region while the seconds pass', async () => {
    await sent()
    const waiting = line()
    expect(document.activeElement).toBe(waiting)
    expect(waiting!.closest('[role=status], [role=alert], [aria-live]')).toBeNull()
    const before = live().map(words)
    pass(5)
    expect(words(waiting)).toContain('so far: 5.')
    expect(live().map(words)).toEqual(before)
    expect(document.activeElement).toBe(waiting)
  })

  it('counts from the send, also after a visit to another step', async () => {
    await sent()
    pass(3)
    click('Review matches →')
    pass(4)
    back()
    expect(words(line())).toContain('so far: 7.')
    pass(1)
    expect(words(line())).toContain('so far: 8.')
    expect(vi.getTimerCount()).toBe(1)
  })

  it.each<[string, (answer: PromiseWithResolvers<Match[]>) => void]>([
    ['an answer', ({ resolve }) => resolve([idea('Look')])],
    ['an error', ({ reject }) => reject(new Error('No answer'))],
    ['an edit', () => click('What about my cat?')],
    ['a step change', () => click('Review matches →')],
    ['another page', () => root.replaceChildren()],
  ])('stops its timer after %s', async (_, end) => {
    const answer = await sent()
    pass(2)
    expect(vi.getTimerCount()).toBe(1)
    end(answer)
    await settle()
    expect(line()).toBeNull()
    pass(1)
    expect(vi.getTimerCount()).toBe(0)
  })
})
