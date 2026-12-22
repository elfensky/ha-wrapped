// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import {
  air,
  api,
  back,
  bell,
  button,
  choose,
  click,
  field,
  labels,
  mount,
  odd,
  page,
  presence,
  save,
  savedBell,
  savedMeter,
  selection,
  settle,
  stored,
  toPreview,
  toReview,
  type,
} from './fake-page.ts'

const savedAir = stored(air, 'co2:Office')
const savedPresence = stored(presence, `presence:Office#${presence.id}`)
const secondAir = { ...air, id: 'sensor.second', registryId: 'reg-second', label: 'Shelf air' }
const secondPresence = { ...presence, id: 'binary_sensor.door', registryId: 'reg-d', label: 'Door' }
const version = (scope: string) => selection?.versions[scope]?.version

describe('a save without stories', () => {
  const stops = /stops the collection.+[Ss]tored days stay until you delete them/

  it('is possible after the owner removed the last story', async () => {
    await mount([savedMeter], { ids: ['grid'] })
    toReview()
    field('Grid electricity').click()
    click('Preview week →')
    expect(page()).toMatch(stops)
    back()
    await save()
    expect(selection).toMatchObject({ ids: [], items: [{ id: savedMeter.id }] })
    expect(page()).toContain('Collection has stopped')
  })

  it('is possible after the owner removed the last device', async () => {
    await mount([savedMeter], { ids: ['grid'] })
    field('Main meter').click()
    toPreview()
    expect(page()).toMatch(stops)
    back()
    await save()
    expect(selection).toMatchObject({ ids: [], items: [] })
  })

  it('is possible after the owner removed a stored device without a story', async () => {
    await mount([savedMeter])
    field('Main meter').click()
    toReview()
    await save()
    expect(selection).toMatchObject({ ids: [], items: [] })
  })
})

describe('stories that restart', () => {
  it('names each story of a room that gets a second presence device', async () => {
    const ids = ['presence:Office', 'air:Office']
    await mount([savedAir, savedPresence, secondPresence, savedMeter], { ids: [...ids, 'grid'] })
    field('Door').click()
    toPreview()
    expect(page()).toMatch(/start again tomorrow: Office presence, Office air\./)
    expect(page()).toMatch(/delete these stories first.+at once, unless collection is paused/)
    back()
    await save()
    expect([version('presence:Office'), version('grid')]).toEqual([2, 1])
  })

  it('names the air story of a room that loses its presence device', async () => {
    await mount([savedAir, savedPresence], { ids: ['presence:Office', 'air:Office'] })
    field('Chair').click()
    toPreview()
    expect(page()).toMatch(/start again tomorrow: Office air\./)
    expect(page()).toMatch(/Office presence stops with this save.+tomorrow/)
    back()
    await save()
    expect(version('presence:Office')).toBe(2)
  })

  it('says nothing when a device joins that no stored story shares', async () => {
    await mount([savedAir, bell, savedMeter], { ids: ['air:Office', 'grid'] })
    field('Front bell').click()
    toReview()
    field('Front bell').click()
    click('Preview week →')
    expect(page()).not.toContain('tomorrow')
    back()
    await save()
    expect(Object.values(selection!.versions).map((v) => v.version)).toEqual([1, 1, 1])
  })

  it('says that a story stops when the owner only takes it out', async () => {
    await mount([savedMeter], { ids: ['grid', 'gridNight'] })
    toReview()
    field('Overnight grid share').click()
    click('Preview week →')
    expect(page()).toContain('Overnight grid share stops with this save.')
    expect(page()).not.toContain('tomorrow')
  })
})

describe('devices with one role', () => {
  it('blocks the save when a stored device shares its role, and leads to the answer', async () => {
    const moved = stored({ ...secondAir, area: 'Attic' }, 'co2:Attic')
    await mount([savedAir, moved, savedBell], { ids: ['doorbell:Front bell'] })
    toReview()
    // The last 'Change' that is not of a doorbell belongs to the attic.
    field('Front bell')
    const rows = [...document.querySelectorAll('button')].filter((b) => b.textContent === 'Change')
    rows[1]!.click()
    type('Room of Shelf air', 'Office')
    click('Use this room')
    click('Preview week →')
    expect(page()).toMatch(/answer: Desk air, Shelf air\./)
    expect(button('Save selection').disabled).toBe(true)
    click('Answer in Review')
    click('Use Desk air')
    await save()
    expect(selection?.items.map((i) => i.id)).toEqual([air.id, bell.id])
  })

  it('does not stop a chosen story because of a new device beside its stored one', async () => {
    await mount([savedAir, secondAir], { ids: ['air:Office'] })
    field('Shelf air').click()
    toPreview()
    expect(page()).toMatch(/answer: Desk air, Shelf air\./)
    expect(page()).not.toContain('stops')
    expect(button('Save selection').disabled).toBe(true)
    click('Answer in Review')
    click('Use Desk air')
    expect((await save()).ids).toEqual(['air:Office'])
    expect(version('presence:Office')).toBe(1)
  })

  it('blocks the save when a chosen new story waits for an answer', async () => {
    await mount([air, secondAir])
    field('Desk air').click()
    toReview()
    field('Office air').click()
    back()
    back()
    field('Shelf air').click()
    toPreview()
    expect(page()).toMatch(/answer: Desk air, Shelf air\..+before you save/)
    expect(button('Save selection').disabled).toBe(true)
  })

  it('names new devices without an answer, and does not let them block other stories', async () => {
    await mount([air, secondAir, savedMeter], { ids: ['grid'] })
    field('Desk air').click()
    field('Shelf air').click()
    toPreview()
    expect(page()).toMatch(/answer: Desk air, Shelf air\..+leaves them out/)
    back()
    await save()
    expect(selection?.items.map((i) => i.id)).toEqual([savedMeter.id])
  })

  it('takes no two devices without a room for one', async () => {
    const items = ['a', 'b'].map((id) => ({ ...odd, id: `sensor.${id}`, label: `Thing ${id}` }))
    await mount(items)
    field('Show 2 other').click()
    field('Thing a').click()
    field('Thing b').click()
    toReview()
    for (const { label } of items) {
      choose(`What does ${label} measure?`, 'CO₂ in a room')
      labels(`What does ${label} measure?`)[0]!.closest('form')!.requestSubmit()
    }
    await settle()
    expect(labels('Room of Thing')).toHaveLength(2)
    expect(page()).not.toContain('Choose one device')
  })
})

describe('the preview', () => {
  it('has the scene of the example', async () => {
    await mount([savedMeter, savedBell], { ids: ['grid', 'doorbell:Front bell'] })
    toPreview()
    expect(document.querySelector('.hero.electricity > .scene')).not.toBeNull()
    click('Front bell')
    expect(document.querySelector('.hero.doorbell > .scene')).not.toBeNull()
  })

  const open = { ...air, area: null, selected: true }

  it('does not lead back to Review while a save runs', async () => {
    await mount([savedMeter, open], { ids: ['grid'] })
    toPreview()
    expect(button('Answer in Review').disabled).toBe(false)
    api.saveSelection.mockReturnValue(new Promise(() => {}))
    click('Save selection')
    expect(button('Answer in Review').disabled).toBe(true)
  })

  it('does not say that nothing is stored when stories are stored', async () => {
    await mount([savedMeter], { ids: ['grid'] })
    toPreview()
    expect(page()).not.toContain('Nothing is stored yet')
    expect(page()).toContain('Your changes are not stored yet.')
  })

  it('says that nothing is stored before the first save', async () => {
    await mount([bell])
    field('Front bell').click()
    toReview()
    field('Front bell').click()
    click('Preview week →')
    expect(page()).toContain(
      'Nothing is stored yet. Collection starts after you save, unless it is paused.',
    )
  })
})
