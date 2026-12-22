// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import type { Setup } from '../web/api.ts'
import { mountSetup } from '../web/setup.ts'
import {
  air,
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
  field,
  idea,
  labels,
  meter,
  mount,
  odd,
  page,
  plug,
  presence,
  previewed,
  roomless,
  root,
  save,
  saved,
  savedBell,
  savedMeter,
  settle,
  stored,
  toDiscovery,
  toPreview,
  toReview,
  type,
  words,
} from './fake-page.ts'

describe('setup wizard', () => {
  it('Offline save never invokes AI', async () => {
    await mount([savedMeter], { ids: ['grid'] })
    toPreview()
    click('Save selection')
    await settle()
    expect(api.saveSelection).toHaveBeenCalledOnce()
    expect(api.previewRequest).not.toHaveBeenCalled()
    expect(api.suggest).not.toHaveBeenCalled()
  })

  it('Changing devices resets consent', async () => {
    await mount([savedMeter, bell])
    await previewed()
    approve()
    expect(button('Send').disabled).toBe(false)
    back()
    field('Front bell').click()
    toDiscovery()
    expect(button('Send').disabled).toBe(true)
    expect(root.querySelector('pre')).toBeNull()
  })

  it('Markup stays inert', async () => {
    await mount([{ ...savedMeter, label: '<i>Meter</i>' }])
    expect(page()).toContain('<i>Meter</i>')
    await answered(idea('<b>Idea</b>'))
    const reason = root.querySelector('.reason')!
    expect(reason.textContent).toBe('<b>Idea</b>')
    expect(reason.querySelector('b')).toBeNull()
    expect(root.querySelector('i')).toBeNull()
  })
})

describe('devices', () => {
  it('shows the home, its time zone and the connection', async () => {
    await mount([meter])
    expect(page()).toContain('Fictional home')
    expect(page()).toContain('Europe/Brussels')
    expect(page()).toContain('Connected')
    expect(page()).toMatch(/private rooms/i)
  })

  it('selects only the devices of an earlier save', async () => {
    await mount([savedMeter, bell])
    expect(field('Main meter').checked).toBe(true)
    expect(field('Front bell').checked).toBe(false)
    expect(page()).toContain('1 of 2 selected')
    field('Front bell').click()
    expect(page()).toContain('2 of 2 selected')
  })

  it('hides entities of kind other until the owner asks, but never a selected one', async () => {
    const kept = stored({ ...odd, id: 'sensor.kept', label: 'Kept thing' }, 'co2:Attic')
    await mount([meter, odd, kept])
    expect(labels('Odd thing')).toEqual([])
    expect(labels('Kept thing')).toHaveLength(1)
    field('Show 1 other').click()
    expect(labels('Odd thing')).toHaveLength(1)
  })

  it('filters by text and by area, and keeps the filter', async () => {
    await mount([meter, air, bell, { ...presence, area: 'Hall' }])
    type('Search', 'DESK')
    expect(labels('Main meter')).toEqual([])
    expect(labels('Desk air')).toHaveLength(1)
    expect(labels('Chair')).toHaveLength(1)
    choose('Area', 'Hall')
    expect(labels('Desk air')).toEqual([])
    toDiscovery()
    back()
    expect(field('Search').value).toBe('DESK')
    expect(labels('Desk air')).toEqual([])
    type('Search', '')
    choose('Area', 'No area')
    expect(labels('Main meter')).toHaveLength(1)
    expect(labels('Chair')).toEqual([])
    type('Search', 'nothing like this')
    expect(page()).toContain('No device matches')
  })

  it('keeps an absent stored device apart from a new one with its entity id', async () => {
    const stranger = { ...meter, label: 'New meter' }
    const absent = { ...savedMeter, registryId: 'reg-old', label: 'Old meter' }
    const status = { state: 'offline', review: [meter.id] } as unknown as Setup['status']
    await mount([stranger, absent], { status })
    expect(words(labels('Old meter')[0])).toContain('Missing in Home Assistant')
    expect(words(labels('New meter')[0])).not.toContain('Missing')
    field('Old meter').click()
    field('New meter').click()
    toReview()
    click('Yes, grid import')
    field('Grid electricity').click()
    const { items } = await save()
    expect(items.map((i) => [i.registryId, i.role])).toEqual([['reg-sensor.meter', 'grid']])
  })

  it('marks only the stored device that is gone, also when another one has its entity id', async () => {
    const renamed = { ...savedMeter, label: 'Renamed meter' }
    const absent = stored({ ...meter, registryId: 'reg-old', label: 'Old meter' }, 'flap')
    const status = { state: 'offline', review: [meter.id] } as unknown as Setup['status']
    await mount([renamed, absent], { status })
    expect(words(labels('Renamed meter')[0])).not.toContain('Missing')
    expect(words(labels('Old meter')[0])).toContain('Missing')
    await mount([meter], { status })
    expect(page()).not.toContain('Missing')
  })

  it('drops an area filter whose area the owner renamed', async () => {
    await mount([air, { ...presence, area: 'Hall' }])
    field('Desk air').click()
    choose('Area', 'Office')
    toReview()
    click('Change')
    type('Room of Desk air', 'Study')
    click('Use this room')
    back()
    back()
    expect(labels('Desk air')).toHaveLength(1)
    expect(labels('Chair')).toHaveLength(1)
  })

  it('restores the saved selection', async () => {
    await mount([savedMeter, bell])
    field('Main meter').click()
    field('Front bell').click()
    click('Reset selection')
    expect(field('Main meter').checked).toBe(true)
    expect(field('Front bell').checked).toBe(false)
  })

  it('keeps the page with a retry when the inventory fails', async () => {
    api.inventory.mockRejectedValueOnce(new Error('Home Assistant is away'))
    mountSetup(root, api)
    await settle()
    expect(alertText()).toContain('Home Assistant is away')
    api.inventory.mockRejectedValueOnce(new Error('Still away'))
    click('Try again')
    await settle()
    expect(alertText()).toContain('Still away')
    await mount([meter])
    expect(field('Main meter').checked).toBe(false)
  })

  it('tries again only once at a time, and shows that it does', async () => {
    api.inventory.mockRejectedValueOnce(new Error('Home Assistant is away'))
    mountSetup(root, api)
    await settle()
    const late = Promise.withResolvers<Setup>()
    api.inventory.mockReturnValueOnce(late.promise)
    button('Try again').focus()
    click('Try again')
    click('Trying again…')
    expect(button('Trying again…').getAttribute('aria-disabled')).toBe('true')
    expect(document.activeElement).toBe(button('Trying again…'))
    expect(api.inventory).toHaveBeenCalledTimes(2)
    late.reject(new Error('Still away'))
    await settle()
    expect(alertText()).toContain('Still away')
    expect(document.activeElement).toBe(button('Try again'))
  })

  it('names the demo', async () => {
    await mount([meter], { demo: true })
    expect(page()).toMatch(/demo.+fictional/i)
  })
})

describe('review', () => {
  it('confirms the grid meter, and selects no story by itself', async () => {
    await mount([meter])
    field('Main meter').click()
    toReview()
    expect(labels('Grid electricity')).toEqual([])
    click('Yes, grid import')
    expect(field('Grid electricity').checked).toBe(false)
    field('Grid electricity').click()
    const { items, ids } = await save()
    expect(items).toMatchObject([{ id: meter.id, role: 'grid' }])
    expect(ids).toEqual(['grid'])
  })

  it('leaves out only the stories of a meter that is not the grid, and can undo it', async () => {
    await mount([meter, bell])
    field('Main meter').click()
    field('Front bell').click()
    toReview()
    click('No')
    expect(labels('Grid electricity')).toEqual([])
    expect(buttons('Yes, grid import')).toEqual([])
    field('Front bell').click()
    click('Use it again')
    click('No')
    expect(await save()).toMatchObject({ items: [{ id: bell.id }], ids: ['doorbell:Front bell'] })
  })

  it('confirms a pet flap', async () => {
    await mount([contact])
    field('Little door').click()
    toReview()
    click('Yes, a pet flap')
    field('Pet flap').click()
    expect(await save()).toMatchObject({ items: [{ role: 'flap' }], ids: ['flap'] })
  })

  it('lets the owner name the rooms when Home Assistant refuses the registry', async () => {
    await mount([roomless, { ...presence, area: null }], { mode: 'manual' })
    expect(page()).toMatch(/refused.+registry/)
    field('Desk air').click()
    field('Chair').click()
    toReview()
    for (const name of ['Desk air', 'Chair']) {
      type(`Room of ${name}`, '  ')
      buttons('Use this room')[0]!.click()
      expect(alertText()).toMatch(/room/)
      type(`Room of ${name}`, ' Study #1 ')
      buttons('Use this room')[0]!.click()
    }
    field('Study ＃1 air gap').click()
    expect(await save()).toMatchObject({
      items: [
        { area: 'Study #1', role: 'co2:Study ＃1' },
        { area: 'Study #1', role: `presence:Study ＃1#${presence.id}` },
      ],
      ids: ['airGap:Study ＃1'],
    })
  })

  it('keeps the text of one answer while the owner gives another', async () => {
    await mount([roomless, contact])
    field('Desk air').click()
    field('Little door').click()
    toReview()
    type('Room of Desk air', 'Stu')
    click('Yes, a pet flap')
    expect(field('Room of Desk air').value).toBe('Stu')
  })

  it('asks for the name and the power profile of a plug', async () => {
    await mount([plug])
    field('Smart plug').click()
    toReview()
    type('Name of the appliance', 'Wash:er')
    type('Start power', '5')
    type('Idle power', '10')
    click('Use this appliance')
    expect(alertText()).toMatch(/idle power/)
    expect(field('Name of the appliance').value).toBe('Wash:er')
    type('Start power', '10')
    type('Idle power', '4.5')
    click('Use this appliance')
    field('Wash：er').click()
    expect(await save()).toMatchObject({
      items: [{ role: 'plug:Wash：er', profile: { startWatts: 10, idleWatts: 4.5 } }],
      ids: ['cycles:Wash：er'],
    })
  })

  it('leaves a skipped plug out', async () => {
    await mount([plug, savedMeter], { ids: ['grid'] })
    field('Smart plug').click()
    toReview()
    click('Skip this device')
    expect(page()).toContain('Skipped')
    expect(await save()).toMatchObject({ items: [{ id: meter.id }], ids: ['grid'] })
  })

  it('lets the owner choose between two devices with one role', async () => {
    const second = { ...air, id: 'sensor.second', label: 'Shelf air' }
    await mount([air, second])
    field('Desk air').click()
    field('Shelf air').click()
    toReview()
    expect(labels('Office air')).toEqual([])
    click('Use Shelf air')
    field('Office air').click()
    const { items, ids } = await save()
    expect(items.map((i) => i.id)).toEqual([second.id])
    expect(ids).toEqual(['air:Office'])
  })

  it('asks again for a device that no longer fits its role', async () => {
    await mount([stored(presence, 'co2:Office')])
    toReview()
    expect(page()).toMatch(/no longer fits/)
    choose('What does Chair measure?', 'Presence in a room')
    click('Use this measurement')
    field('Office presence').click()
    expect((await save()).ids).toEqual(['presence:Office'])
    expect(saved().items[0]!.role).toBe(`presence:Office#${presence.id}`)
  })

  it('lets the owner choose the measurement of another entity', async () => {
    await mount([odd])
    field('Show 1 other').click()
    field('Odd thing').click()
    toReview()
    const options = [...field<HTMLSelectElement>('What does Odd thing measure?').options]
    expect(options.map((o) => o.text)).toEqual(['Choose a measurement', 'CO₂ in a room'])
    choose('What does Odd thing measure?', 'CO₂ in a room')
    click('Use this measurement')
    type('Room of Odd thing', 'Attic')
    click('Use this room')
    field('Attic air').click()
    expect(await save()).toMatchObject({ items: [{ role: 'co2:Attic' }], ids: ['air:Attic'] })
  })

  it('gives two entities of kind other with one label different names', async () => {
    // One entity id, as an absent stored device and a new one can have.
    const ring = { ...odd, id: 'event.ring', unit: null, label: 'Ring' }
    const rings = [ring, { ...ring, registryId: 'reg-new' }]
    await mount(rings)
    field('Show 2 other').click()
    for (const label of labels('Ring')) (label.control as HTMLInputElement).click()
    toReview()
    for (let i = 0; i < rings.length; i++) {
      choose('What does Ring (event.ring) measure?', 'Doorbell presses')
      buttons('Use this measurement')[0]!.click()
    }
    field('Ring 2').click()
    expect((await save()).items.map((i) => i.role)).toEqual(['doorbell:Ring', 'doorbell:Ring 2'])
  })

  it('says when an entity fits no story', async () => {
    await mount([{ ...odd, unit: '°C' }])
    field('Show 1 other').click()
    field('Odd thing').click()
    toReview()
    expect(page()).toContain('fits no story')
    click('Skip this device')
    expect(page()).toContain('Skipped')
  })

  it('shows a stored device that moved to another area', async () => {
    await mount([stored({ ...air, area: 'Study' }, 'co2:Office')], { ids: ['air:Office'] })
    toReview()
    expect(page()).toMatch(/use the room Office.+places it in Study/)
    click('Use Study')
    expect(field('Study air').checked).toBe(false)
    click('Preview week →')
    expect(page()).toMatch(/Office air stops.+tomorrow/)
  })

  it('takes an area with a reserved character for the same room', async () => {
    await mount([stored({ ...air, area: 'Room #1' }, 'co2:Room ＃1')])
    toReview()
    expect(page()).not.toContain('places it in')
  })

  it('lets the owner correct a confirmed profile', async () => {
    const profile = { startWatts: 10, idleWatts: 5 }
    await mount([stored(plug, 'plug:Washer', { profile })], { ids: ['cycles:Washer'] })
    toReview()
    click('Change')
    expect(field('Name of the appliance').value).toBe('Washer')
    type('Start power', '20')
    click('Use this appliance')
    click('Preview week →')
    expect(page()).toMatch(/start again tomorrow: Washer\./)
    click('Save selection')
    expect(saved().items).toMatchObject([{ profile: { startWatts: 20, idleWatts: 5 } }])
  })
})

describe('preview and save', () => {
  it('warns before a save that ends a stored device', async () => {
    await mount([savedMeter, bell], { ids: ['grid'] })
    toPreview()
    expect(page()).not.toContain('tomorrow')
    back()
    back()
    back()
    field('Main meter').click()
    toPreview()
    expect(page()).toMatch(/Grid electricity stops.+tomorrow.+delete these stories first/)
  })

  it('keeps the stored stories selected, in the order of the matches', async () => {
    await mount([savedMeter, savedBell], { ids: ['doorbell:Front bell', 'grid'] })
    toReview()
    expect(field('Grid electricity').checked).toBe(true)
    expect(field('Overnight grid share').checked).toBe(false)
    expect((await save()).ids).toEqual(['grid', 'doorbell:Front bell'])
  })

  it('shows a labelled fictional week, and stores nothing before the save', async () => {
    const done = vi.fn()
    await mount([savedMeter], { ids: ['grid', 'gridNight'] }, done)
    toPreview()
    expect(page()).toMatch(/fictional/i)
    expect(words(root.querySelector('h1'))).toContain('98.7 kWh')
    click('Overnight grid share')
    expect(words(root.querySelector('h1'))).toContain('17%')
    expect(api.saveSelection).not.toHaveBeenCalled()
    expect(done).not.toHaveBeenCalled()
    click('Save selection')
    await settle()
    expect(done).toHaveBeenCalledOnce()
    expect(page()).toContain('Ready for a recap')
  })

  it('keeps every choice when the save fails', async () => {
    const done = vi.fn()
    await mount([savedMeter], { ids: ['grid'] }, done)
    api.saveSelection.mockRejectedValueOnce(new Error('The disk is full'))
    toPreview()
    click('Save selection')
    click('Saving…')
    expect(button('← Back').disabled).toBe(true)
    await settle()
    expect(api.saveSelection).toHaveBeenCalledOnce()
    expect(alertText()).toContain('The disk is full')
    expect(done).not.toHaveBeenCalled()
    click('Save selection')
    await settle()
    expect(api.saveSelection).toHaveBeenCalledTimes(2)
    expect(saved().ids).toEqual(['grid'])
    expect(done).toHaveBeenCalledOnce()
  })

  it('shows what an empty home needs, with a route to the examples and no save', async () => {
    await mount([])
    toDiscovery()
    expect(page()).toContain('Needs a CO₂ sensor in ppm.')
    click('See the fictional examples')
    expect(page()).toMatch(/fictional/i)
    click('Presence')
    expect(button('Save selection').disabled).toBe(true)
  })

  it('refuses to save a stored device without an answer', async () => {
    await mount([stored(presence, 'co2:Office'), savedBell], { ids: ['doorbell:Front bell'] })
    toPreview()
    expect(page()).toMatch(/answer: Chair\./)
    expect(button('Save selection').disabled).toBe(true)
  })
})

describe('keyboard and screen reader', () => {
  it('moves the focus to the heading of a new step, and marks the step', async () => {
    await mount([savedMeter])
    toDiscovery()
    expect(document.activeElement).toBe(root.querySelector('h1'))
    expect(words(root.querySelector('nav [aria-current=step]'))).toContain('Discovery')
    root.querySelector<HTMLButtonElement>('nav button')!.click()
    expect(words(root.querySelector('nav [aria-current=step]'))).toContain('Devices')
  })

  it('keeps the focus inside the step after an answer', async () => {
    await mount([{ ...meter, selected: true }])
    toReview()
    button('Yes, grid import').focus()
    click('Yes, grid import')
    expect(root.contains(document.activeElement)).toBe(true)
    field('Grid electricity').focus()
    field('Grid electricity').click()
    expect(document.activeElement).toBe(field('Grid electricity'))
  })

  it('keeps the focus on a story of a room with a quote in its name', async () => {
    await mount([{ ...air, area: 'The "den" \\', selected: true }])
    toReview()
    field('The "den" \\ air').focus()
    field('The "den" \\ air').click()
    expect(document.activeElement).toBe(field('The "den" \\ air'))
    expect(field('The "den" \\ air').checked).toBe(true)
  })

  it('never leaves the focus on nothing after a request', async () => {
    await mount([savedMeter])
    await previewed()
    approve()
    button('Send').focus()
    click('Send')
    expect(words(document.activeElement)).toContain('Waiting')
    await settle()
    expect(words(document.activeElement)).toBe('Answer of the AI Task')
    api.suggest.mockRejectedValueOnce(new Error('No answer'))
    click('Review request')
    await settle()
    approve()
    button('Send').focus()
    click('Send')
    await settle()
    expect(words(document.activeElement)).toContain('No answer')
  })

  it('announces the request and the answer', async () => {
    await mount([savedMeter])
    await previewed()
    const status = root.querySelector('[role=status]')
    expect(words(status)).toMatch(/request is ready/)
    approve()
    click('Send')
    await settle()
    expect(words(status)).toMatch(/answer/)
  })
})
