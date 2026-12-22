// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import {
  air,
  back,
  bell,
  button,
  buttons,
  choose,
  click,
  contact,
  field,
  labels,
  meter,
  mount,
  odd,
  page,
  plug,
  root,
  roomless,
  save,
  savedBell,
  selection,
  stored,
  toReview,
  type,
  words,
} from './fake-page.ts'

const selected = <T extends object>(item: T) => ({ ...item, selected: true })
const focused = () => document.activeElement!
const groupOf = (node: Element) => node.closest('[role=group]')?.getAttribute('aria-label')

describe('unfinished answers', () => {
  it('stay across steps, and are named before the save', async () => {
    await mount([selected(roomless), selected({ ...odd, label: 'Odd thing' }), savedBell], {
      ids: ['doorbell:Front bell'],
    })
    toReview()
    type('Room of Desk air', 'Stu')
    choose('What does Odd thing measure?', 'CO₂ in a room')
    back()
    click('Review matches →')
    expect(field('Room of Desk air').value).toBe('Stu')
    expect(field('What does Odd thing measure?').value).toBe('co2')
    click('Preview week →')
    expect(page()).toMatch(/did not submit your answer for: Desk air, Odd thing\./)
    click('Answer in Review')
    type('Room of Desk air', '')
    choose('What does Odd thing measure?', 'Choose a measurement')
    click('Preview week →')
    expect(page()).not.toContain('did not submit')
  })

  it('of a confirmed device are named too, and end with Cancel', async () => {
    await mount([stored(air, 'co2:Office')], { ids: ['air:Office'] })
    toReview()
    expect(buttons('Cancel')).toEqual([])
    button('Change').focus()
    click('Change')
    type('Room of Desk air', 'Study')
    click('Preview week →')
    expect(page()).toMatch(/did not submit your answer for: Desk air\./)
    expect(button('Save selection').disabled).toBe(false)
    click('Answer in Review')
    button('Cancel').focus()
    click('Cancel')
    expect(focused()).toBe(button('Change'))
    expect(page()).toContain('CO₂ in a room: Office')
    click('Change')
    expect(field('Room of Desk air').value).toBe('Office')
    type('Room of Desk air', 'Study')
    click('Use this room')
    click('Preview week →')
    expect(page()).not.toContain('did not submit')
  })

  it('give back the earlier answer with Cancel, also after a new measurement', async () => {
    const thing = { ...odd, id: 'binary_sensor.odd', unit: null }
    await mount([stored(thing, 'flap')], { ids: ['flap'] })
    toReview()
    click('Change')
    choose('What does Odd thing measure?', 'Motion in a room')
    click('Use this measurement')
    expect(labels('Room of Odd thing')).toHaveLength(1)
    click('Cancel')
    expect(field('Pet flap').checked).toBe(true)
    expect((await save()).items).toMatchObject([{ role: 'flap' }])
  })
})

describe('devices with one label', () => {
  const twin = { ...bell, id: 'event.other', registryId: 'reg-other' }

  it('keep a chosen story on its device', async () => {
    await mount([twin, bell])
    labels('event.bell')[0]!.click()
    toReview()
    field('Front bell').click()
    back()
    back()
    labels('event.other')[0]!.click()
    toReview()
    expect(field('Front bell (event.bell)').checked).toBe(true)
    expect(field('Front bell (event.other)').checked).toBe(false)
    await save()
    expect(selection?.items.map((i) => [i.id, i.role])).toEqual([
      ['event.other', 'doorbell:Front bell 2'],
      ['event.bell', 'doorbell:Front bell'],
    ])
    expect(selection?.ids).toEqual(['doorbell:Front bell'])
  })

  it('do not pass a chosen story to the other device', async () => {
    await mount([twin, bell])
    labels('event.bell')[0]!.click()
    toReview()
    field('Front bell').click()
    back()
    back()
    labels('event.bell')[0]!.click()
    labels('event.other')[0]!.click()
    toReview()
    for (const input of root.querySelectorAll<HTMLInputElement>('.tile input'))
      expect(input.checked).toBe(false)
  })

  it('show their entity id in questions', async () => {
    await mount(['a', 'b'].map((id) => selected({ ...meter, id: `sensor.${id}` })))
    toReview()
    expect(buttons('No').map(groupOf)).toEqual(['Main meter (sensor.a)', 'Main meter (sensor.b)'])
  })
})

describe('questions with a keyboard or a screen reader', () => {
  it('give each repeated control the name of its device', async () => {
    const saved = stored(air, 'co2:Office', { label: 'Shelf air' })
    await mount([selected(meter), selected(plug), saved, selected(contact)])
    toReview()
    expect(buttons('No').map(groupOf)).toEqual(['Main meter', 'Little door'])
    expect(groupOf(button('Skip this device'))).toBe('Smart plug')
    expect(groupOf(button('Change'))).toBe('Shelf air')
    click('Skip this device')
    expect(groupOf(button('Use it again'))).toBe('Smart plug')
    click('Change')
    expect(groupOf(button('Cancel'))).toBe('Shelf air')
  })

  it('link an error to its field, and move the focus there', async () => {
    await mount([selected(plug)])
    toReview()
    const name = field('Name of the appliance')
    const start = field('Start power')
    const idle = field('Idle power')
    const invalid = () => [...root.querySelectorAll('[aria-invalid=true]')]
    const steps: [HTMLInputElement, RegExp, () => void][] = [
      [name, /name/, () => type('Name of the appliance', 'Washer')],
      [idle, /idle power above 0 W/, () => type('Idle power', '10')],
      [start, /start power/, () => type('Start power', '20')],
    ]
    for (const [input, message, fix] of steps) {
      click('Use this appliance')
      expect(invalid()).toEqual([input])
      expect(focused()).toBe(input)
      const problem = document.getElementById(input.getAttribute('aria-describedby')!)
      expect(words(problem)).toMatch(message)
      fix()
    }
    click('Use this appliance')
    expect(invalid()).toEqual([])
    expect(field('Washer').checked).toBe(false)
  })

  it('move the focus to the next open question, and then to the stories', async () => {
    await mount([selected(roomless), selected(meter), selected(contact)])
    toReview()
    click('Yes, grid import')
    expect(focused().getAttribute('aria-label')).toBe('Little door')
    click('No')
    expect(focused().getAttribute('aria-label')).toBe('Desk air')
    type('Room of Desk air', 'Office')
    click('Use this room')
    expect(words(focused())).toBe('Choose stories')
  })

  it('keep the focus on a device that has another question', async () => {
    await mount([selected(odd), selected(meter)])
    toReview()
    choose('What does Odd thing measure?', 'CO₂ in a room')
    click('Use this measurement')
    expect(focused().getAttribute('aria-label')).toBe('Odd thing')
    click('Skip this device')
    expect(focused().getAttribute('aria-label')).toBe('Main meter')
    click('Use it again')
    expect(focused().getAttribute('aria-label')).toBe('Odd thing')
  })

  it('keep the focus on the same device, also when another question comes first', async () => {
    const attic = selected({ ...air, area: 'Attic' })
    const shelf = { ...attic, id: 'sensor.shelf', registryId: 'reg-shelf', label: 'Shelf' }
    const floor = { ...attic, id: 'sensor.floor', registryId: 'reg-floor', label: 'Floor' }
    await mount([stored(air, 'co2:Office'), shelf, floor])
    toReview()
    for (const name of ['Desk air', 'Shelf', 'Floor']) {
      const change = buttons('Change').find((b) => groupOf(b) === name)
      change!.click()
      expect(focused().getAttribute('aria-label')).toBe(name)
      click('Cancel')
    }
  })

  it('move the focus to a choice that the answer of the device opened', async () => {
    const shelf = selected({ ...roomless, id: 'sensor.shelf', registryId: 'reg-s', label: 'Shelf' })
    await mount([stored(air, 'co2:Office'), shelf, selected(contact)])
    toReview()
    type('Room of Shelf', 'Office')
    click('Use this room')
    expect(focused().getAttribute('aria-label')).toBe('Choose one device')
  })
})
