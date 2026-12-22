import type { Item, Kind } from '../src/ha.ts'
import type { Status } from '../src/store.ts'
import { button, el, type Child } from './dom.ts'
import { box, checkbox, footer, hero } from './parts.ts'
import { edited, measureOf, missingItems, roleFor, selectedItems, type Wizard } from './wizard.ts'

const states: Record<Status['state'], string> = {
  idle: 'Connected · Collects nothing yet',
  connecting: 'Connecting to Home Assistant…',
  collecting: 'Connected · Collects data',
  paused: 'Collection is paused',
  offline: 'Home Assistant does not answer now',
}

const kinds: Record<Kind, string> = {
  presence: 'Presence',
  motion: 'Motion',
  co2: 'CO₂',
  energy: 'Energy',
  power: 'Power',
  contact: 'Contact',
  doorbell: 'Doorbell',
  cycle: 'Appliance cycle',
  other: 'Other',
}

/** Tells apart two devices with one label. */
export const detailsOf = (item: Item) =>
  [kinds[item.kind], item.unit, item.area, item.id].filter(Boolean).join(' · ')

function toggle(w: Wizard, item: Item, selected: boolean) {
  item.selected = selected
  w.skipped.delete(item)
  // A device that gets its name from its label gets it now. A later one must not take the name.
  const kind = measureOf(item)
  if (selected && !item.role && (kind === 'doorbell' || kind === 'cycle'))
    item.role = roleFor(w, item, kind)
  edited(w)
}

function isShown({ filter }: Wizard, item: Item): boolean {
  const { text, area, others } = filter
  if (item.kind === 'other' && !others && !item.selected) return false
  if (area && (area === 'none' ? item.area : area !== `in ${item.area}`)) return false
  const wanted = text.trim().toLowerCase()
  return [item.label, item.id, item.area].some((t) => t?.toLowerCase().includes(wanted))
}

const areasOf = (w: Wizard) => [...new Set(w.items.flatMap((i) => i.area ?? []))].sort()

function filters(w: Wizard, paint: () => void): Child[] {
  const { filter } = w
  const search = el('input', {
    type: 'search',
    id: 'search',
    value: filter.text,
    input: () => {
      filter.text = search.value
      paint()
    },
  })
  const areas = areasOf(w)
  const option = (value: string, name: string) =>
    el('option', { value, selected: filter.area === value }, name)
  const area = el(
    'select',
    {
      id: 'area',
      change: () => {
        filter.area = area.value
        paint()
      },
    },
    option('', 'All areas'),
    ...areas.map((name) => option(`in ${name}`, name)),
    option('none', 'No area'),
  )
  const hidden = w.items.filter((i) => i.kind === 'other' && !i.selected).length
  const showOthers = (others: boolean) => {
    filter.others = others
    paint()
  }
  return [
    el(
      'div',
      { class: 'fields' },
      el('label', {}, 'Search', search),
      areas.length > 0 && el('label', {}, 'Area', area),
    ),
    hidden > 0 &&
      checkbox(
        filter.others,
        showOthers,
        'others',
        `Show ${hidden} other ${hidden === 1 ? 'entity' : 'entities'}`,
        el('small', {}, 'Wrapped does not recognise these. In Review, you say what they measure.'),
      ),
  ]
}

function deviceList(w: Wizard) {
  const list = el('div')
  const count = el('span', { class: 'tag' })
  const missing = missingItems(w)
  const paintCount = () => {
    count.textContent = `${selectedItems(w).length} of ${w.items.length} selected`
  }
  const paint = () => {
    const rows = w.items.flatMap((item, i) => {
      if (!isShown(w, item)) return []
      const change = (selected: boolean) => {
        toggle(w, item, selected)
        paintCount()
      }
      const lost =
        missing.has(item) &&
        el('strong', {}, 'Missing in Home Assistant. Keep it if it can return, or choose another.')
      const about = el('small', {}, detailsOf(item))
      return checkbox(item.selected === true, change, `device-${i}`, item.label, about, lost)
    })
    list.replaceChildren(...(rows.length ? rows : [el('p', {}, 'No device matches.')]))
  }
  paint()
  paintCount()
  const repaint = () => {
    paint()
    w.say(`${list.querySelectorAll('input').length} devices shown`)
  }
  return { list, count, repaint }
}

export function devices(w: Wizard): Child[] {
  const { name, zone, demo, mode, status } = w.setup
  const { filter } = w
  // A room that the owner renamed in Review can be gone.
  if (filter.area.startsWith('in ') && !areasOf(w).includes(filter.area.slice(3))) filter.area = ''
  const { list, count, repaint } = deviceList(w)
  return [
    hero('Meet your home.', 'Choose which devices Wrapped can use.', 'electricity'),
    el(
      'div',
      { class: 'body' },
      demo && box('Demo', el('p', {}, 'This is a fictional home. No real device is connected.')),
      el('div', { class: 'row' }, el('h2', {}, name), count),
      el('p', { class: 'hint' }, `${states[status.state]} · Time zone ${zone}`),
      mode === 'manual' &&
        box(
          'Rooms are unknown',
          el(
            'p',
            {},
            'Home Assistant refused access to its device registry. You can still choose devices here, and you name their rooms in Review.',
          ),
        ),
      el(
        'p',
        { class: 'hint' },
        'Nothing is selected for you. Private rooms, such as bedrooms and bathrooms, stay out unless you select them.',
      ),
      ...filters(w, repaint),
      list,
      el('p', { class: 'hint' }, 'Only selected devices enter discovery.'),
    ),
    footer(
      w,
      button('Discover stories →', () => w.go(1), { class: 'primary' }),
    ),
  ]
}
