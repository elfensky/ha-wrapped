// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import type { Item } from '../src/ha.ts'
import { api as service } from '../web/api.ts'
import { api, dates, fact, headline, home, page, press, root, settle } from './fake-recap.ts'

const meter: Item = {
  id: 'sensor.meter',
  registryId: 'reg-meter',
  area: null,
  label: 'Main meter',
  kind: 'energy',
  unit: 'kWh',
  role: 'grid',
  selected: true,
}
const store = () => {
  home.ids = ['grid']
  home.facts = dates('2026-12-14', '2026-12-19').map((date) => fact('grid', date, 6))
}
/** Loads the page again, with the fake service in place of the real one. */
async function start() {
  vi.resetModules()
  vi.doMock('../web/api.ts', () => ({ api }))
  await import('../web/main.ts')
  await settle()
}

beforeEach(() => {
  api.inventory.mockImplementation(async () => ({
    name: 'Fictional home',
    zone: 'Europe/Brussels',
    demo: false,
    mode: 'registry',
    items: [{ ...meter }],
    ids: ['grid'],
    providers: [],
    status: home.status,
  }))
})

it('has the methods of the real service', () => {
  expect(Object.keys(api).sort()).toEqual(Object.keys(service).sort())
})

it('opens the recap of the current week when stories are stored', async () => {
  store()
  await start()
  expect(api.recap.mock.calls[0]).toEqual(['week', ''])
  expect(headline()).toBe('36 kWh from the grid.')
  // A new page must not move the focus of the owner.
  expect(document.activeElement).toBe(document.body)
})

it('opens the setup without stored stories, and the recap after a save', async () => {
  await start()
  expect(headline()).toBe('Meet your home.')
  await press('Discover stories →')
  await press('Review matches →')
  await press('Preview week →')
  store()
  await press('Save selection')
  expect(headline()).toBe('36 kWh from the grid.')
  expect(document.activeElement).toBe(root.querySelector('h1'))
})

it('shows a first failure, with a retry', async () => {
  store()
  api.recap.mockRejectedValueOnce(new Error('No answer'))
  await start()
  expect(page()).toContain('No answer')
  await press('Try again')
  expect(headline()).toBe('36 kWh from the grid.')
})

it('goes from the recap to the setup and back', async () => {
  store()
  await start()
  await press('Change setup')
  expect(headline()).toBe('Meet your home.')
  expect(document.activeElement).toBe(root.querySelector('h1'))
  await press('← Back to the recap')
  expect(headline()).toBe('36 kWh from the grid.')
})

it('uses the stored theme in the setup too', async () => {
  localStorage.setItem('ha-wrapped-theme', 'dark')
  await start()
  expect(document.documentElement.dataset.theme).toBe('dark')
})
