import type { SolarOptions, SolarReport } from '../src/solar.ts'
import { button, el, svg, swap } from './dom.ts'
import { amount, dateText } from './format.ts'

type Results = NonNullable<SolarReport['results']>
const euros = new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR' })
const money = (v: number) => euros.format(Math.abs(v) < 0.005 ? 0 : v)
const arrayName = (n: number) => (n === 1 ? '1 panel' : `${n} panels`)
const kWh = (value: number) => amount(value, 'kWh')

const ink = 'var(--desk)'
const cream = '#fff0c4'
const mint = '#78debf'
const path = (d: string, fill = ink) => svg('path', { d, fill })
const line = (d: string, stroke = ink, width = 6) =>
  svg('path', { d, fill: 'none', stroke, 'stroke-width': width, 'stroke-linecap': 'round' })

function rack(panels: number) {
  const columns = panels <= 5 ? panels : Math.ceil(Math.sqrt(panels * 2.2))
  const rows = Math.ceil(panels / columns)
  const scale = Math.min(290 / (columns * 52), 139 / (rows * 66))
  const half = columns * 26
  const top = 181 - rows * 66 * scale
  return svg(
    'g',
    { transform: `translate(267 ${top}) skewX(-17) scale(${scale})` },
    ...Array.from({ length: rows }, (_, i) => line(`M${-half} ${i * 66 + 33}h${half * 2}`)),
    ...Array.from({ length: panels }, (_, i) => {
      const row = Math.floor(i / columns)
      const across = Math.min(columns, panels - row * columns)
      const x = (i % columns) * 52 - across * 26
      return svg(
        'g',
        { transform: `translate(${x} ${row * 66})` },
        svg('rect', { width: 52, height: 66, rx: 4, fill: ink }),
        svg('rect', { x: 3, y: 3, width: 46, height: 59, rx: 2, fill: '#6353d7' }),
        path('M3 3H49L3 44Z', '#8a81ff'),
        line('M18 4V61M34 4V61M4 18H48M4 33H48M4 48H48', '#cfc1ff', 1.8),
      )
    }),
  )
}

function garden({ panels, battery }: SolarReport) {
  return svg(
    'svg',
    {
      viewBox: '0 0 540 248',
      role: 'img',
      'aria-label': `Garden with ${arrayName(panels)}${battery ? ' and a battery' : ''}`,
    },
    svg('circle', { cx: 433, cy: 75, r: 58, fill: '#ff6646' }),
    svg('circle', { cx: 433, cy: 75, r: 42, fill: cream }),
    path(
      'M25 67q0-18 25-18a26 26 0 0 1 51 3q25-3 25 15zM310 31q2-9 13-9a14 14 0 0 1 27 1q14-3 14 8z',
      cream,
    ),
    path('M19 226Q90 57 271 180Q469 31 521 226Z', mint),
    path('M19 226Q125 140 298 206Q481 116 521 226Z', '#35a792'),
    path('M54 181V98L25 158H41L18 193H51V227H59V193H91L70 158H85L54 98Z'),
    line('M241 141V226M215 226L240 186L270 226', ink, 10),
    battery > 0 && line('M241 159C252 244 363 191 419 201'),
    rack(panels),
    battery > 0 &&
      svg(
        'g',
        {},
        svg('rect', {
          x: 406,
          y: 140,
          width: 74,
          height: 86,
          rx: 10,
          fill: cream,
          stroke: ink,
          'stroke-width': 7,
        }),
        line('M428 155H458', ink, 5),
        path('M450 164L425 193H440L435 213L461 184H446Z', '#ff6646'),
      ),
    line('M18 228H523', ink, 7),
    line('M133 226Q76 229 94 197Q100 187 94 179', ink, 7),
    path('M113 228Q109 210 124 200L122 185L134 192H146L158 185L156 200Q170 218 166 228Z'),
    line('M132 202h2M146 202h2', cream, 4),
  )
}

function cover(report: SolarReport, { both, batterySaving }: Results) {
  const { from, to, measured, expected, panels, watts, battery } = report
  const delta = batterySaving <= -0.005 ? 'costs an extra' : 'saves'
  return el(
    'div',
    { class: 'solar-cover' },
    el(
      'div',
      {},
      el('b', {}, from === to ? dateText(from!) : `${dateText(from!)} – ${dateText(to!)}`),
      el('h1', { tabindex: -1 }, `${money(both.saving)} in estimated savings`),
      el(
        'p',
        {},
        `${arrayName(panels)} at ${watts} W each${battery ? ` with a ${battery} kWh battery` : ''}. `,
        battery > 0 &&
          el(
            'strong',
            {},
            `The battery ${delta} ${money(Math.abs(batterySaving))} compared with panels alone.`,
          ),
      ),
      both.cost <= -0.005 &&
        el('p', {}, `This estimate includes ${money(-both.cost)} in net export credit.`),
      el(
        'p',
        { class: 'solar-coverage' },
        `Based on ${measured.toLocaleString('en-GB')} of ${expected.toLocaleString('en-GB')} hours. `,
        measured < expected && 'Only measured hours count.',
      ),
      report.link &&
        /^https:\/\//i.test(report.link) &&
        el('a', { href: report.link, rel: 'noreferrer', target: '_blank' }, report.source),
    ),
    garden(report),
  )
}

type Calculate = (options: SolarOptions) => void

function controls(report: SolarReport, calculate: Calculate) {
  const field = (name: keyof SolarOptions, min: number, max: number, step: number | string = 1) =>
    el('input', {
      id: `solar-${name}`,
      type: 'number',
      name,
      required: true,
      min,
      max,
      step,
      value: report[name],
    })
  const panels = field('panels', 1, 100)
  const watts = field('watts', 100, 1000)
  const battery = field('battery', 0, 100, 'any')
  const submit = (event: Event) => {
    event.preventDefault()
    calculate({
      panels: panels.valueAsNumber,
      watts: watts.valueAsNumber,
      battery: battery.valueAsNumber,
    })
  }
  const form = el('form', { submit, 'aria-label': 'Solar setup' })
  const preset = (count: number) =>
    button(
      String(count),
      () => {
        if (panels.readOnly) return
        panels.value = String(count)
        form.requestSubmit()
      },
      {
        id: `solar-${count}`,
        'aria-label': arrayName(count),
        'aria-pressed': String(count === report.panels),
      },
    )
  form.append(
    el(
      'div',
      { class: 'solar-presets' },
      el('b', {}, 'Panel presets'),
      el('div', {}, ...[1, 2, 5, 10].map(preset)),
    ),
    el('label', {}, 'Panels', panels),
    el('label', {}, 'Watts per panel', watts),
    el('label', {}, 'Usable battery (kWh)', battery),
    el('button', { type: 'submit', class: 'primary', id: 'solar-calculate' }, 'Calculate'),
  )
  return form
}

function comparison(report: SolarReport, results: Results) {
  const { cost, load, panelsOnly, both, batteryOnly } = results
  const { battery, panels } = report
  const row = (label: string, value: Results['both'], selected: boolean) =>
    el(
      'tr',
      { class: selected ? 'chosen' : null },
      el('th', { scope: 'row' }, label),
      el('td', {}, money(value.cost)),
      el('td', {}, money(value.saving)),
    )
  return el(
    'section',
    {},
    el('h2', {}, 'How the options compare'),
    el(
      'p',
      {},
      `Grid electricity alone would cost ${money(cost)} for ${kWh(load)} at current rates.`,
    ),
    el(
      'table',
      {},
      el('caption', { class: 'sr' }, 'Estimated electricity costs compared with the grid alone'),
      el(
        'thead',
        {},
        el(
          'tr',
          {},
          ...['Setup', 'Cost', 'Saving'].map((name) => el('th', { scope: 'col' }, name)),
        ),
      ),
      el(
        'tbody',
        {},
        ...panelsOnly.map((value) =>
          row(arrayName(value.panels), value, value.panels === panels && !battery),
        ),
        battery > 0 && row('Battery alone', batteryOnly, false),
        battery > 0 && row(`${arrayName(panels)} + battery`, both, true),
      ),
    ),
    battery > 0 &&
      el(
        'p',
        { class: 'hint' },
        report.assumptions.shift
          ? `Alone, the battery buys ${kWh(batteryOnly.charged)} at the lower rate and supplies ${kWh(batteryOnly.discharged)} at the higher rate. With panels, it charges only from surplus solar power.`
          : 'The price difference cannot cover battery losses. The battery charges only from surplus solar power.',
      ),
  )
}

function supply(report: SolarReport, { load, both }: Results) {
  const { direct, charged, discharged, imported, generated, exported } = both
  const parts = [
    { label: 'Direct from panels', value: direct, color: '#ff8759' },
    ...(report.battery > 0
      ? [{ label: 'From the battery', value: discharged, color: '#39b39c' }]
      : []),
    { label: 'From the grid', value: imported, color: '#8b77de' },
  ]
  const percent = (value: number) => `${(100 * value) / load}%`
  let start = 0
  return el(
    'section',
    { class: 'solar-supply' },
    el(
      'h2',
      {},
      load > 0
        ? `Solar covers ${amount((100 * (direct + discharged)) / load, '%')} of home use`
        : 'No measured home use',
    ),
    load > 0 &&
      svg(
        'svg',
        { width: '100%', height: 22, 'aria-hidden': 'true' },
        ...parts.map(({ value, color }) => {
          const segment = svg('rect', {
            x: percent(start),
            width: percent(value),
            height: 22,
            fill: color,
          })
          start += value
          return segment
        }),
      ),
    el(
      'dl',
      {},
      ...parts.map(({ label, value, color }) =>
        el(
          'div',
          {},
          el(
            'dt',
            {},
            svg(
              'svg',
              { width: 14, height: 14, 'aria-hidden': 'true' },
              svg('circle', { cx: 7, cy: 7, r: 7, fill: color }),
            ),
            label,
          ),
          el('dd', {}, kWh(value)),
        ),
      ),
    ),
    el(
      'p',
      {},
      `The panels generate ${kWh(generated)}. `,
      report.battery > 0 && `The battery takes in ${kWh(charged)}. `,
      `The grid receives ${kWh(exported)}, worth ${money(exported * report.assumptions.exportRate)}.`,
    ),
    el(
      'p',
      { class: 'hint' },
      'Typical solar output can overstate savings on cloudy days. Estimates exclude equipment and installation.',
    ),
  )
}

function assumptions({ assumptions, source, battery }: SolarReport) {
  const { rate, exportRate, efficiency, power } = assumptions
  const clock = (hour: number) => `${String(hour).padStart(2, '0')}:00`
  const slots = (rate.second ? [rate, rate.second] : [rate])
    .map(({ start, end }) => `${clock(start)}–${clock(end)}`)
    .join(' and ')
  return el(
    'details',
    {},
    el('summary', {}, 'Rates, solar source and assumptions'),
    el(
      'p',
      {},
      `Grid electricity costs €${rate.day}/kWh from ${slots} ${rate.weekdaysOnly ? 'on weekdays' : 'every day'} in home time. Other hours cost €${rate.night}/kWh. Each exported kWh earns €${exportRate}.`,
    ),
    el(
      'p',
      {},
      'Solar output uses typical values for each month and local hour from ',
      source,
      '. Actual weather, shade and changes within the hour can reduce savings.',
    ),
    el(
      'p',
      {},
      'Grid imports represent home use. Costs exclude fixed fees. A negative cost means export credits exceed the cost of imports.',
    ),
    battery > 0 &&
      el(
        'p',
        {},
        `The battery starts empty and resets after missing hours. It returns ${efficiency * 100}% of the energy it takes in. Charging and discharge each have a ${power} kW limit. Unused charge earns no credit.`,
      ),
  )
}

export function mountSolar(
  root: HTMLElement,
  request: (options: SolarOptions) => Promise<SolarReport>,
): void {
  const status = el('div', { role: 'status' })
  const page = el('div')
  root.replaceChildren(el('div', { class: 'solar' }, status, page))
  function busy(value: boolean) {
    page.setAttribute('aria-busy', String(value))
    for (const field of page.querySelectorAll('input')) field.readOnly = value
    for (const control of page.querySelectorAll('button'))
      control.setAttribute('aria-disabled', String(value))
  }
  async function calculate(options: SolarOptions) {
    if (page.getAttribute('aria-busy') === 'true') return
    busy(true)
    const retrying = status.contains(document.activeElement)
    status.className = 'solar-status'
    status.replaceChildren('Calculating solar savings…')
    let report: SolarReport
    try {
      report = await request(options)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Solar estimates are unavailable.'
      const retry = button('Retry', () => void calculate(options))
      status.replaceChildren(
        el(
          'span',
          { role: 'alert' },
          message,
          page.firstChild && ' The previous estimate remains below.',
        ),
        retry,
      )
      if (retrying) retry.focus()
      return
    } finally {
      busy(false)
    }
    const results = report.results
    if (!results) {
      swap(
        page,
        el(
          'div',
          { class: 'solar-cover' },
          el(
            'div',
            {},
            el('h1', { tabindex: -1 }, 'No grid readings'),
            el(
              'p',
              {},
              `0 of ${report.expected.toLocaleString('en-GB')} hours measured. Check the grid import meter in Home Assistant.`,
            ),
          ),
          garden(report),
        ),
      )
    } else {
      swap(
        page,
        cover(report, results),
        controls(report, calculate),
        el('div', { class: 'solar-results' }, comparison(report, results), supply(report, results)),
        assumptions(report),
      )
    }
    const heading = page.querySelector('h1')!
    status.className = 'sr'
    status.textContent = heading.textContent
    if (retrying) heading.focus()
  }
  void calculate({})
}
