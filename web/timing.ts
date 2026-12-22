import type { Pattern, Report } from '../src/patterns.ts'
import type { Rate, Series } from '../src/energy-types.ts'
import { el, svg } from './dom.ts'
import { dateText } from './format.ts'

const clock = (h: number) => String(h).padStart(2, '0') + ':00'
const euro = (value: number) =>
  value.toLocaleString('en-IE', { style: 'currency', currency: 'EUR' })
const watts = (kw: number) =>
  kw > 0 && kw < 0.001 ? '<1 W' : Math.round(kw * 1000).toLocaleString('en-GB') + ' W'
const avg = ({ hours, kwh }: Pattern['slots'][number]) =>
  hours && kwh !== null ? kwh / hours : null
const meterName = (s: { name: string; room: string }) => (s.room ? s.room + ' · ' + s.name : s.name)

function profile(p: Pattern, rate: Rate) {
  const means = p.slots.map(avg)
  const max = Math.max(...means.map((n) => n ?? 0))
  const peaks = means.flatMap((v, i) => (v !== null && watts(v) === watts(max) ? [i] : []))
  const tiny = max > 0 && max < 0.001
  const peak = tiny ? means.indexOf(max) : (peaks[0] ?? -1)
  const title =
    peak < 0
      ? p.room
        ? 'No device readings'
        : 'No grid readings'
      : max === 0
        ? 'No draw in measured hours'
        : tiny
          ? 'Under 1 W in measured hours'
          : peaks.length === 24
            ? 'Steady across all 24 hours'
            : peaks.length > 1
              ? peaks.length + ' hours share the highest average'
              : 'Highest average at ' + clock(peak)
  const dayBand = (h: number) => [rate, rate.second].some((b) => b && h >= b.start && h < b.end)
  const price = (h: number) =>
    dayBand(h) && rate.weekdaysOnly && rate.day !== rate.night
      ? '€' + rate.day + ' weekdays, €' + rate.night + ' weekends'
      : '€' + (dayBand(h) ? rate.day : rate.night)
  const pick = el(
    'select',
    { id: 'clock-hour' },
    ...means.map((_, i) => el('option', { value: i }, clock(i))),
  )
  const value = el('span', { role: 'status' })
  function inspect(i: number) {
    pick.value = String(i)
    const v = means[i]
    value.textContent = (v == null ? 'No data' : watts(v)) + ' · ' + price(i) + ' per kWh'
  }
  inspect(Math.max(0, peak))
  pick.addEventListener('change', () => inspect(Number(pick.value)))
  const bars = means.map((v, i) => {
    const x = 6 + 20 * i
    const height = v === null || max === 0 ? 0 : Math.round((124 * v) / max)
    const bar = svg(
      'g',
      { click: () => inspect(i) },
      svg('title', {}, clock(i) + ' · ' + (v === null ? 'No data' : watts(v))),
      svg('rect', { x: x - 3, y: 0, width: 20, height: 172, fill: 'transparent' }),
      dayBand(i) &&
        rate.day !== rate.night &&
        svg('rect', { x, y: 2, width: 14, height: 5, rx: 2, fill: 'var(--ink)' }),
      v === null
        ? svg('text', { x: x + 7, y: 133 }, '?')
        : svg('rect', {
            x,
            y: 144 - Math.max(2, height),
            width: 14,
            height: Math.max(2, height),
            rx: 4,
            fill: !tiny && max > 0 && peaks.includes(i) ? 'var(--ink)' : 'var(--pop)',
          }),
      i % 4 === 0 && svg('text', { x: x + 9, y: 164 }, String(i).padStart(2, '0')),
    )
    return bar
  })
  const measured = p.slots.reduce((sum, v) => sum + v.hours, 0)
  const total = p.slots.reduce((sum, v) => sum + v.expected, 0)
  return el(
    'div',
    { class: 'day-shape' },
    el(
      'div',
      {},
      el('h1', { tabindex: -1 }, title),
      !tiny &&
        max > 0 &&
        el(
          'p',
          {},
          peaks.length > 1
            ? watts(max) + ' at the displayed precision.'
            : watts(max) +
                ' during the busiest clock hour, averaged over ' +
                p.slots[peak]!.hours +
                ' readings.',
        ),
      el(
        'p',
        {},
        measured.toLocaleString('en-GB') +
          ' of ' +
          total.toLocaleString('en-GB') +
          ' hours recorded.',
      ),
    ),
    el(
      'div',
      {},
      svg(
        'svg',
        {
          viewBox: '0 0 486 172',
          role: 'img',
          'aria-label': 'Mean power by local hour. The table gives all values.',
        },
        svg('path', { d: 'M0 144H486', stroke: 'var(--line)' }),
        ...bars,
      ),
      rate.day !== rate.night &&
        el(
          'small',
          {},
          'Top marks show the ' +
            (rate.day > rate.night ? 'higher' : 'lower') +
            ' price' +
            (rate.weekdaysOnly ? ' on weekdays.' : '.'),
        ),
      el('label', { for: 'clock-hour' }, 'Inspect ', pick),
      value,
    ),
  )
}

function shift(p: Pattern, rate: Rate) {
  const spread = Math.abs(rate.day - rate.night)
  const panel = el('section', {}, el('h2', {}, 'What if you changed the time?'))
  if (!spread || !p.expensive) {
    panel.append(
      el(
        'p',
        {},
        spread
          ? p.expensive === 0
            ? 'Zero use recorded at the higher price.'
            : 'No readings at the higher price.'
          : 'The same price applies at all hours.',
      ),
    )
    return panel
  }
  const available = p.expensive
  const period = p.slots.every((s) => s.hours === s.expected)
    ? 'over the 12 months'
    : 'in measured hours'
  const slider = el('input', { id: 'share', type: 'range', min: 0, max: 100, step: 5, value: 10 })
  const output = el('output', { for: 'share' })
  const share = el('b')
  const update = () => {
    const moved = (available * Number(slider.value)) / 100
    share.textContent = slider.value + '%'
    output.textContent =
      euro(moved * spread) + ' less for ' + moved.toFixed(1) + ' kWh moved ' + period
  }
  update()
  slider.addEventListener('input', update)
  const window = (r: { start: number; end: number }) => clock(r.start) + '–' + clock(r.end)
  const windows = [window(rate), ...(rate.second ? [window(rate.second)] : [])].join(' and ')
  panel.append(
    el(
      'p',
      {},
      available.toFixed(1) +
        ' kWh at the higher price ' +
        period +
        '. ' +
        windows +
        (rate.weekdaysOnly ? ' on weekdays' : ' every day') +
        ' cost €' +
        rate.day +
        '/kWh. Other hours cost €' +
        rate.night +
        '/kWh.',
    ),
    el('label', { for: 'share' }, 'Move ', share, ' of higher-priced use to cheaper hours'),
    slider,
    output,
    el(
      'small',
      {},
      'Use only the share you can move safely. This assumes unchanged energy use at current prices. It excludes fixed fees.',
    ),
  )
  return panel
}

function overnight(p: Pattern) {
  const night = p.slots.slice(0, 5)
  const n = night.reduce((sum, v) => sum + v.hours, 0)
  const kwh = night.reduce((sum, v) => sum + (v.kwh ?? 0), 0)
  return el(
    'section',
    {},
    el('h2', {}, 'From midnight to 05:00'),
    n
      ? el('p', { class: 'night-draw' }, watts(kwh / n) + ' on average')
      : el('p', {}, 'No overnight readings.'),
    n > 0 &&
      el('p', {}, kwh.toFixed(1) + ' kWh over ' + n.toLocaleString('en-GB') + ' measured hours.'),
    n > 0 &&
      el(
        'small',
        {},
        'This includes useful work and standby power. Check timers and sleep settings before assigning a cause.',
      ),
  )
}

function details(p: Pattern) {
  return el(
    'details',
    {},
    el('summary', {}, 'Hourly averages and coverage'),
    el(
      'table',
      {},
      el('caption', {}, meterName(p)),
      el(
        'thead',
        {},
        el(
          'tr',
          {},
          ...['Start', 'Mean', 'Hours measured'].map((s) => el('th', { scope: 'col' }, s)),
        ),
      ),
      el(
        'tbody',
        {},
        ...p.slots.map((v, i) => {
          const n = avg(v)
          return el(
            'tr',
            {},
            el('th', { scope: 'row' }, clock(i)),
            el('td', {}, n === null ? 'No data' : watts(n)),
            el('td', {}, v.hours + ' of ' + v.expected),
          )
        }),
      ),
    ),
  )
}

/** Compare power over complete periods, since months have different lengths. */
function change(device: Series) {
  const prior = device.months.slice(-4, -1)
  const last = device.months.at(-1)
  if (
    !last ||
    prior.length !== 3 ||
    [...prior, last].some((u) => u.kwh === null || u.hours !== u.expected || !u.hours)
  )
    return []
  const before =
    prior.reduce((sum, u) => sum + u.kwh!, 0) / prior.reduce((sum, u) => sum + u.hours, 0)
  const after = last.kwh! / last.hours
  return [{ device, before, after, delta: after - before }]
}

function trend(report: Report) {
  const comparable = report.rooms.flatMap((r) => r.children ?? []).flatMap(change)
  const lead = comparable.toSorted((a, b) => Math.abs(b.delta) - Math.abs(a.delta))[0]
  const month = report.months.at(-1)!
  const headline =
    lead && Math.abs(lead.delta) >= 0.001
      ? meterName(lead.device) +
        ' averaged ' +
        watts(Math.abs(lead.delta)) +
        (lead.delta > 0 ? ' more' : ' less') +
        ' in ' +
        dateText(month + '-01').slice(2) +
        '.'
      : comparable.length
        ? 'No change reached one watt.'
        : 'No device has four complete months.'
  return el(
    'section',
    { class: 'trend' },
    el('h2', {}, 'Largest recent change'),
    el('p', {}, headline),
    lead &&
      Math.abs(lead.delta) >= 0.001 &&
      el(
        'p',
        {},
        watts(lead.after) +
          ' compared with ' +
          watts(lead.before) +
          ' across the preceding three months.',
      ),
    el(
      'small',
      {},
      comparable.length +
        (comparable.length === 1 ? ' device' : ' devices') +
        ' with four complete months. A seasonal change or a new connection can explain a difference.',
    ),
  )
}

export function mountTiming(root: HTMLElement, report: Report) {
  const pick = el(
    'select',
    { id: 'meter' },
    ...report.patterns.map((p, i) => el('option', { value: i }, meterName(p))),
  )
  const panel = el('div')
  function draw() {
    const p = report.patterns[Number(pick.value)]!
    panel.replaceChildren(
      profile(p, report.rate),
      el('div', { class: 'timing-split' }, shift(p, report.rate), overnight(p)),
      details(p),
    )
  }
  pick.addEventListener('change', draw)
  draw()
  root.replaceChildren(
    el(
      'article',
      { class: 'timing' },
      el(
        'div',
        { class: 'timing-top' },
        el('label', { for: 'meter' }, 'Meter ', pick),
        el('span', {}, dateText(report.from) + ' – ' + dateText(report.to) + ' · ' + report.zone),
      ),
      panel,
      trend(report),
    ),
  )
}
