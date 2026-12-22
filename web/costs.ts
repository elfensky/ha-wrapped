import type { Costs, Rate, Series, Usage } from '../src/energy-types.ts'
import { button, el, svg } from './dom.ts'
import { amount, dateText } from './format.ts'

const euros = new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR' })
const money = (value: number) => euros.format(value)
const full = (u: Usage) => u.cost !== null && u.hours === u.expected
const ranked = (list: Series[]) =>
  list.toSorted((a, b) => (b.total.cost ?? -1) - (a.total.cost ?? -1))
const coverage = (u: Usage, unit = 'device-hours') =>
  `${u.hours.toLocaleString('en-GB')} of ${u.expected.toLocaleString('en-GB')} ${unit}`

function pricing({ rate, zone, grid }: Costs) {
  const clock = (hour: number) => String(hour).padStart(2, '0') + ':00'
  const window = ({ start, end }: Pick<Rate, 'start' | 'end'>) => `${clock(start)}–${clock(end)}`
  const slots = [window(rate), ...(rate.second ? [window(rate.second)] : [])].join(' and ')
  const g = grid.total
  return el(
    'details',
    { class: 'pricing' },
    el('summary', {}, 'Current rates and grid import'),
    el(
      'p',
      {},
      `€${rate.day}/kWh from ${slots} ${rate.weekdaysOnly ? 'on weekdays' : 'every day'} (${zone}). €${rate.night}/kWh at all other times.`,
    ),
    el(
      'p',
      {},
      'Room totals add the available readings from tracked devices. Overlapping meters can count the same energy twice. These estimates exclude fixed charges.',
    ),
    el(
      'p',
      {},
      el('b', {}, 'Grid import'),
      g.cost === null
        ? ' has no readings.'
        : ` came to ${money(g.cost)} for ${amount(g.kwh!, 'kWh')} (${coverage(g, 'hours')}).`,
      ' The grid meter is separate from the device totals.',
    ),
  )
}

function house() {
  const [ink, cream, red, blue, gold, mint] = [
    'var(--desk)',
    '#fff0c4',
    '#ff6646',
    '#6a55da',
    '#ffd45c',
    '#78debf',
  ]
  const dot = (cx: number, cy: number, r: number, fill: string) =>
    svg('circle', { cx, cy, r, fill })
  const path = (d: string, fill = ink) => svg('path', { d, fill })
  const line = (d: string, width: number, stroke = ink) =>
    svg('path', { d, fill: 'none', stroke, 'stroke-width': width, 'stroke-linecap': 'round' })
  const star = (x: number, y: number) =>
    svg('path', {
      d: 'M0 -16Q1 -1 12 0Q1 1 0 16Q-1 1 -12 0Q-1 -1 0 -16',
      fill: cream,
      transform: `translate(${x} ${y})`,
    })
  return svg(
    'svg',
    { viewBox: '0 0 520 238', 'aria-hidden': 'true' },
    dot(146, 98, 80, red),
    path('M17 220Q42 105 205 210Q434 47 506 220Z', blue),
    star(56, 91),
    star(404, 55),
    star(472, 124),
    path('M65 220v-48l-33 9 33-72 34 71-27-8v48M466 220v-37l-23 5 26-51 26 51-22-5v37'),
    path('M105 221V105H76L257 8l83 44V29h32v41l69 35h-30v116Z'),
    path('M257 29l-24 34h18l-7 25 36-42h-20l9-17Z', gold),
    path('M114 105H252V215H114Z', cream),
    path('M263 105H402V215H263Z', mint),
    line('M151 105v23', 5),
    dot(151, 144, 12, gold),
    path('M123 141Q151 94 179 141Z', red),
    path('M126 177h116v8H126zM135 185h7v30h-7zM224 185h7v30h-7z'),
    line('M202 169q-38-11-40 11t-18 17', 7),
    path('M183 178Q179 150 193 141l-2-26 13 10h13l14-10-2 26q14 14 8 37Z'),
    dot(202, 137, 3, gold),
    dot(218, 137, 3, gold),
    path('M206 144h8l-4 4Z', red),
    svg('rect', { x: 275, y: 121, width: 76, height: 94, rx: 6, fill: ink }),
    svg('rect', { x: 280, y: 126, width: 66, height: 84, rx: 3, fill: cream }),
    line('M289 135h13', 6),
    dot(334, 135, 4, red),
    dot(313, 175, 29, ink),
    dot(313, 175, 23, blue),
    path('M291 171q18 17 42-5-7 12-1 18-25 31-41-13Z', mint),
    line('M299 164q4-6 12-6', 4, cream),
    path(
      'M377 189Q342 160 358 149q17 2 19 40Q361 132 389 124q15 18-12 65Q396 150 399 167q3 10-22 22',
    ),
    path('M359 185h37l-6 30h-25Z', red),
    line('M14 221H506', 8),
  )
}

function opening(data: Costs, rooms: Series[]) {
  const known = rooms.filter((r) => r.total.cost !== null)
  const cost = known.reduce((sum, r) => sum + r.total.cost!, 0)
  const kwh = known.reduce((sum, r) => sum + r.total.kwh!, 0)
  const first = known[0]
  const partial = rooms.some((r) => !full(r.total))
  const grid = data.grid.total
  return el(
    'div',
    { class: 'cost-cover' },
    el(
      'div',
      {},
      el('b', {}, `${dateText(data.from)} – ${dateText(data.to)}`),
      el(
        'h1',
        { tabindex: -1 },
        first
          ? `${partial ? 'Partial estimate · ' : ''}${money(cost)} in tracked electricity`
          : 'No device readings yet',
      ),
      first &&
        el(
          'p',
          {},
          `Estimate for ${amount(kwh, 'kWh')} at current rates. `,
          cost > 0 &&
            `${first.name} accounted for ${amount((first.total.cost! / cost) * 100, '%')} of the tracked cost.`,
        ),
      first &&
        partial &&
        el('p', {}, 'Missing readings can change the ranking. Totals include measured hours only.'),
      grid.cost !== null &&
        el(
          'p',
          {},
          'Grid import · ' + price(grid) + '. ',
          first &&
            !partial &&
            full(grid) &&
            grid.cost > 0 &&
            cost <= grid.cost &&
            'Devices account for ' + amount((100 * cost) / grid.cost, '%') + ' of grid cost.',
        ),
      !first &&
        el(
          'p',
          {},
          rooms.length
            ? 'Check the meter history in Home Assistant for this period.'
            : 'Add a device meter to the energy configuration to see room costs.',
        ),
    ),
    house(),
  )
}

function price(u: Usage) {
  return u.cost === null ? 'No data' : money(u.cost) + (full(u) ? '' : ' · Partial')
}

type Mode = 'Rooms' | 'Devices'
type Select = (mode: Mode, item: Series) => void

function ranking(list: Series[], mode: Mode, selected: Series, select: Select) {
  const max = list[0]?.total.cost || 1
  const rows = list.map((item) => {
    const { name, room, total } = item
    const count = item.children?.length ?? 0
    const context = mode === 'Devices' ? room : count === 1 ? '1 device' : count + ' devices'
    return el(
      'li',
      {},
      el(
        'button',
        {
          type: 'button',
          'aria-pressed': String(item === selected),
          click: () => select(mode, item),
        },
        el('span', {}, el('b', {}, name), el('small', {}, context)),
        el(
          'span',
          {},
          price(total),
          total.kwh !== null && el('small', {}, amount(total.kwh, 'kWh')),
        ),
        total.cost !== null &&
          svg(
            'svg',
            { width: '100%', height: 6, 'aria-hidden': 'true' },
            svg('rect', { width: `${(total.cost / max) * 100}%`, height: 6, rx: 3 }),
          ),
      ),
    )
  })
  return el('ol', { 'aria-label': mode + ' by estimated cost' }, ...rows)
}

function withinRoom(room: Series, select: Select) {
  const list = ranked(room.children ?? [])
  return el(
    'div',
    { class: 'in-room' },
    el('h3', {}, 'Devices in this room'),
    ...list.map((d) =>
      el(
        'button',
        { type: 'button', click: () => select('Devices', d) },
        el('b', {}, d.name),
        el(
          'span',
          {},
          room.total.cost && d.total.cost !== null
            ? amount((d.total.cost / room.total.cost) * 100, '%') + ' · '
            : '',
          price(d.total),
          ' ›',
        ),
      ),
    ),
  )
}

const monthText = (key: string) => dateText(key + '-01').slice(2)
const energy = (u: Usage) => (u.kwh === null ? '—' : amount(u.kwh, 'kWh'))

function monthlyTable(months: string[], current: Series) {
  return el(
    'details',
    {},
    el('summary', {}, 'Monthly readings'),
    el(
      'table',
      {},
      el('caption', {}, `${current.name} · Hours measured across tracked devices`),
      el(
        'thead',
        {},
        el(
          'tr',
          {},
          ...['Month', 'Cost', 'Energy', 'Hours'].map((name) => el('th', { scope: 'col' }, name)),
        ),
      ),
      el(
        'tbody',
        {},
        ...current.months.map((u, i) =>
          el(
            'tr',
            {},
            el('th', { scope: 'row' }, monthText(months[i]!)),
            el('td', {}, price(u)),
            el('td', {}, energy(u)),
            el('td', {}, `${u.hours} of ${u.expected}`),
          ),
        ),
      ),
    ),
  )
}

/** With too few complete months, compare only the amounts that the meters recorded. */
function recordedPeak(months: string[], current: Series) {
  const recorded = current.months.flatMap((u, i) => (u.cost === null ? [] : [{ i, cost: u.cost }]))
  const [first, second] = recorded.sort((a, b) => b.cost - a.cost)
  if (!first || !second || money(first.cost) === money(second.cost)) return ''
  const i = first.i
  const measured = current.months[i]!
  const share = contributor(current, i)
  return `Largest recorded total was ${monthText(months[i]!)} at ${money(first.cost)} (${coverage(measured)})${share || '.'} Missing readings can change the ranking. `
}

function pattern(months: string[], current: Series) {
  const complete = months.flatMap((month, i) => {
    const u = current.months[i]!
    return full(u) ? [{ month, cost: u.cost! }] : []
  })
  const peak = Math.max(...complete.map((u) => u.cost))
  const leaders = complete.filter((u) => money(u.cost) === money(peak)).map((u) => u.month)
  if (complete.length < 12) {
    const best =
      complete.length < 2
        ? recordedPeak(months, current)
        : leaders.length === complete.length
          ? 'Every complete month came to ' + money(peak) + '. '
          : leaders.length === 1
            ? 'Highest complete month was ' + monthText(leaders[0]!) + ' at ' + money(peak) + '. '
            : leaders.length > 1
              ? leaders.length + ' complete months shared the high of ' + money(peak) + '. '
              : ''
    return el(
      'p',
      {},
      best,
      complete.length +
        ' of 12 complete months. A question mark means no data. Dashed bars show partial months.',
    )
  }
  const costs = complete.map((u) => u.cost)
  if (leaders.length === 12) return el('p', {}, `Every month came to ${money(peak)}.`)
  const headline =
    leaders.length === 1
      ? `Highest month was ${monthText(leaders[0]!)} at ${money(peak)}.`
      : `${leaders.length} months shared the high of ${money(peak)}.`
  // Calendar days stay comparable across clock changes and rooms with different meter counts.
  const days = months.map((key) =>
    new Date(Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5)), 0)).getUTCDate(),
  )
  const sum = (values: number[]) => values.reduce((a, b) => a + b, 0)
  const [best] = months
    .slice(0, -2)
    .map((_, i) => {
      const cost = sum(costs.slice(i, i + 3))
      const count = sum(days.slice(i, i + 3))
      return { i, daily: cost / count, other: (sum(costs) - cost) / (sum(days) - count) }
    })
    .sort((a, b) => b.daily - a.daily)
  if (!best || money(best.daily) === money(best.other)) return el('p', {}, headline)
  const from = monthText(months[best.i]!)
  const to = monthText(months[best.i + 2]!)
  const start = from.slice(-4) === to.slice(-4) ? from.split(' ')[0] : from
  return el(
    'p',
    {},
    el('b', {}, headline),
    ` ${start}–${to} averaged ${money(best.daily)} per day, the highest three-month average. The other nine months averaged ${money(best.other)} per day.`,
  )
}

function contributor({ children, months }: Series, index: number) {
  const month = months[index]!
  if (
    !children ||
    children.length < 2 ||
    !month.cost ||
    children.some((d) => d.months[index]!.cost === null)
  )
    return ''
  const items = children.map((d) => ({ name: d.name, cost: d.months[index]!.cost! }))
  const [first, second] = items.sort((a, b) => b.cost - a.cost)
  if (money(first!.cost) === money(second!.cost)) return ''
  return `. ${first!.name} accounted for ${money(first!.cost)}, the largest recorded share.`
}

function monthBars(months: string[], current: Series) {
  const max = Math.max(...current.months.map((u) => u.cost ?? 0)) || 1
  const output = el('output')
  const bars = current.months.map((u, i) => {
    const label = monthText(months[i]!)
    const height = u.cost === null ? 100 : Math.max(3, (u.cost / max) * 100)
    const state = u.cost === null ? 'absent' : full(u) ? 'measured' : 'part'
    const bar = el(
      'button',
      {
        type: 'button',
        role: 'radio',
        class: state,
        click: () => read(i),
        'aria-label': `${label} · ${price(u)} · ${energy(u)} · ${coverage(u)}`,
      },
      svg(
        'svg',
        { width: '100%', height: 124, 'aria-hidden': 'true' },
        u.cost === null
          ? svg('text', { x: '50%', y: '55%' }, '?')
          : u.cost === 0
            ? svg('text', { x: '50%', y: '95%' }, '0')
            : svg('rect', {
                x: '10%',
                width: '80%',
                y: `${100 - height}%`,
                height: `${height}%`,
                rx: 4,
              }),
      ),
      el('span', {}, label.slice(0, 3)),
    )
    bar.addEventListener('keydown', (e) => {
      const step = ['ArrowLeft', 'ArrowUp'].includes(e.key)
        ? -1
        : ['ArrowRight', 'ArrowDown'].includes(e.key)
          ? 1
          : 0
      if (!step && e.key !== 'Home' && e.key !== 'End') return
      e.preventDefault()
      const index = step
        ? (i + step + bars.length) % bars.length
        : e.key === 'Home'
          ? 0
          : bars.length - 1
      read(index)
      bars[index]!.focus()
    })
    return bar
  })
  function read(index: number) {
    bars.forEach((b, i) => {
      b.tabIndex = i === index ? 0 : -1
      b.setAttribute('aria-checked', String(i === index))
    })
    const share = full(current.months[index]!) ? contributor(current, index) : ''
    output.textContent = bars[index]!.getAttribute('aria-label')! + share
  }
  read(bars.length - 1)
  return el(
    'div',
    { class: 'cost-months' },
    el('h3', {}, 'Monthly cost'),
    pattern(months, current),
    el('div', { role: 'radiogroup', 'aria-label': 'Select a month', class: 'cost-bars' }, ...bars),
    output,
    monthlyTable(months, current),
  )
}

function scenario({ total, children }: Series) {
  if (!total.cost || !total.kwh) return null
  const control = el('input', { type: 'range', min: 1, max: 50, value: 10, id: 'cost-cut' })
  const result = el('output', { for: control.id })
  const label = el('label', { for: control.id }, 'Reduce measured use by')
  const percent = el('b', {})
  const update = () => {
    const ratio = control.valueAsNumber / 100
    percent.textContent = control.value + '%'
    control.setAttribute('aria-valuetext', percent.textContent)
    result.textContent = `${money(total.cost! * ratio)} less for ${amount(total.kwh! * ratio, 'kWh')} saved`
  }
  update()
  control.addEventListener('input', update)
  const first = children && ranked(children)[0]
  return el(
    'div',
    { class: 'cost-scenario' },
    el('h3', {}, 'What could change?'),
    el('div', {}, label, percent),
    control,
    result,
    el('p', {}, 'This assumes the same mix of rates for measured hours only.'),
    el(
      'p',
      {},
      first
        ? `Start with ${first.name}. Check its schedule for hours when nobody needs it.`
        : 'If a shorter schedule is safe, try it for a week. Compare kWh on similar days.',
    ),
  )
}

function explore(rooms: Series[], months: string[]) {
  const panel = el('div', { class: 'cost-split' })
  const devices = ranked(rooms.flatMap((r) => r.children ?? []))
  const lists = { Rooms: rooms, Devices: devices }
  const choices = { Rooms: rooms[0]!, Devices: devices[0]! }
  const back = () => panel.querySelector<HTMLElement>('ol [aria-pressed=true]')?.focus()
  function show(mode: Mode, item?: Series) {
    if (item) choices[mode] = item
    const current = choices[mode]
    const title = el('h2', { id: 'cost-name', tabindex: -1 }, current.name)
    const parent = rooms.find((r) => r.children?.includes(current))
    const modes = (['Rooms', 'Devices'] as const).map((m) =>
      button(m, () => show(m), {
        'aria-pressed': String(mode === m),
        disabled: !lists[m].length,
      }),
    )
    const { total } = current
    panel.replaceChildren(
      el(
        'div',
        { class: 'cost-rank' },
        el('h2', {}, 'Where it went'),
        el('div', { class: 'cost-modes', role: 'group', 'aria-label': 'Rank by' }, ...modes),
        ranking(lists[mode], mode, current, show),
      ),
      el(
        'section',
        { 'aria-labelledby': title.id },
        title,
        el(
          'p',
          { class: 'cost-value' },
          price(total),
          total.kwh !== null && ' · ' + amount(total.kwh, 'kWh'),
        ),
        el('small', {}, coverage(total)),
        monthBars(months, current),
        parent
          ? button('View ' + parent.name, () => show('Rooms', parent), { class: 'choice' })
          : withinRoom(current, show),
        scenario(current),
        button('Back to ranking', back, { class: 'return-rank' }),
      ),
    )
    const selected = panel.querySelector<HTMLElement>('ol [aria-pressed=true]')!
    const list = panel.querySelector('ol')!
    list.scrollTop = Math.max(
      0,
      selected.offsetTop - (list.clientHeight - selected.offsetHeight) / 2,
    )
    if (item) title.focus()
    else if (panel.isConnected)
      modes.find((b) => b.getAttribute('aria-pressed') === 'true')!.focus()
  }
  show('Rooms')
  return panel
}

export function mountCosts(root: HTMLElement, data: Costs): void {
  const rooms = ranked(data.rooms)
  root.replaceChildren(
    el(
      'div',
      { class: 'costs' },
      opening(data, rooms),
      pricing(data),
      rooms.length > 0 && explore(rooms, data.months),
    ),
  )
}
