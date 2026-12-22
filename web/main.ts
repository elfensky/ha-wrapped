import type { Report } from '../src/patterns.ts'
import type { SolarReport } from '../src/solar.ts'
import { api, call, type Recap } from './api.ts'
import { mountCosts } from './costs.ts'
import { button, el } from './dom.ts'
import { alertBox } from './parts.ts'
import { mountRecap, opening } from './recap.ts'
import { mountSetup } from './setup.ts'
import { mountSolar } from './solar.ts'
import { openTheme, topRow } from './theme.ts'
import { mountTiming } from './timing.ts'
import { messageOf } from './wizard.ts'

const root = document.getElementById('app')!
const header = document.querySelector('header')!
const focusTitle = () => root.querySelector('h1')?.focus()
const brand = el('b', {}, 'HA Wrapped')
let home: Recap

function pageHeader(active: string) {
  const menu = el('nav', { 'aria-label': 'Pages', class: 'pages' })
  if (home.energy) {
    const links = [
      ['recap', 'Recap'],
      ['costs', 'Costs'],
      ['timing', 'Timing'],
      ...(home.energy.solar ? [['solar', 'Solar']] : []),
    ]
    for (const [id, title] of links)
      menu.append(
        el('a', { href: '#' + id, 'aria-current': id === active ? 'page' : undefined }, title),
      )
  }
  header.replaceChildren(brand, ...(home.energy ? [menu] : []))
}

function recap(focus = true) {
  if (location.hash && location.hash !== '#recap') history.replaceState(null, '', '#recap')
  document.body.className = 'reading'
  pageHeader('recap')
  mountRecap(root, api, setup)
  if (focus) focusTitle()
}

function setup() {
  document.body.className = ''
  header.replaceChildren(brand)
  mountSetup(root, api, recap, recap)
  focusTitle()
}

async function energy(page: string) {
  pageHeader(page)
  document.body.className = 'reading'
  const stage = el('div', { class: 'energy-page' })
  root.replaceChildren(topRow(home.demo && el('span', { class: 'tag' }, 'Fictional demo')), stage)
  if (page === 'solar') {
    mountSolar(stage, (options) => call<SolarReport>('api/solar', options))
    return
  }
  stage.append(
    el(
      'p',
      { role: 'status', class: 'energy-wait' },
      el('span', { class: 'marker', 'aria-hidden': 'true' }),
      'Reading the last 12 complete months…',
    ),
  )
  try {
    const report = await call<Report>('api/costs')
    if (!stage.isConnected) return
    if (page === 'timing') mountTiming(stage, report)
    else mountCosts(stage, report)
  } catch (error) {
    stage.replaceChildren(
      alertBox(
        messageOf(error),
        button('Try again', () => void energy(page), { class: 'choice' }),
      ),
    )
  }
}

function navigate(focus = true) {
  const page = location.hash.slice(1)
  if (
    home.energy &&
    (page === 'costs' || page === 'timing' || (page === 'solar' && home.energy.solar))
  ) {
    void energy(page)
    if (focus) header.querySelector<HTMLElement>('a[aria-current]')?.focus()
  } else recap(focus)
}

async function start() {
  const isRetry = root.contains(document.activeElement)
  root.replaceChildren(opening('', start))
  if (isRetry) focusTitle()
  try {
    home = await api.recap('week', '')
    if (home.ids.length || home.removed.length) navigate(false)
    else mountSetup(root, api, recap)
    if (home.energy)
      window.addEventListener('hashchange', () => {
        if (document.body.classList.contains('reading')) navigate()
      })
  } catch (error) {
    root.replaceChildren(opening(messageOf(error), start))
  }
  if (isRetry) focusTitle()
}
openTheme()
void start()
