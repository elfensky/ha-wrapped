import type { Summary } from '../src/stories.ts'
import { el, svg } from './dom.ts'
import { amount, binNames, capital, binSpan, rangeText, type Range } from './format.ts'

type Bin = Summary['bins'][number]

const NONE = 'No data'
const PARTIAL = 'Partial'

/** The value and the state of a bin. The chart and the table use the same words. */
function valueText({ value, complete }: Bin, unit: string): string {
  if (value === null) return NONE
  return complete ? amount(value, unit) : `${amount(value, unit)}, ${PARTIAL}`
}

// Heights are in pixels. Widths are parts of the chart, so the text keeps its size at any width.
const TOP = 20
const PLOT = 130

function scaleOf({ bins, unit }: Summary) {
  const values = bins.flatMap((b) => b.value ?? [])
  const max = unit === '%' ? 100 : Math.max(0, ...values)
  const min = Math.min(0, ...values)
  const y = (value: number) => TOP + ((max - value) / (max - min || 1)) * PLOT
  // Without a value above zero, the zero line is the floor of the chart, and not its top.
  return { max, min, y: max === min ? () => TOP + PLOT : y }
}

type Scale = ReturnType<typeof scaleOf>

// The longest text that goes up is a little shorter.
const UPRIGHT = 48

/**
 * Text that goes up from a point, so that it fits a narrow bin. Without the space for it above the
 * point, it starts at the floor.
 */
const upright = (x: string, y: number, text: string) =>
  svg(
    'svg',
    { x, y: y < UPRIGHT ? TOP + PLOT - 6 : y, class: 'upright' },
    svg('text', { transform: 'rotate(-90)', dy: '.35em' }, text),
  )

/** The shape of a bin, and its state in words. */
function markOf({ value, complete }: Bin, { y }: Scale, left: number, width: number) {
  const [x, middle] = [`${left + width * 0.1}%`, `${left + width / 2}%`]
  const [zero, bottom] = [y(0), TOP + PLOT]
  const shape = (state: string, top: number, height: number, fill?: string) =>
    svg('rect', { class: `mark${state}`, x, y: top, width: `${width * 0.8}%`, height, fill })
  if (value === null)
    return [shape(' missing', TOP, PLOT, 'url(#no-data)'), upright(middle, bottom - 6, NONE)]
  const state = complete ? '' : ' partial'
  if (value === 0)
    return [
      shape(`${state} zero`, zero - 2, 4),
      svg('text', { x: middle, y: zero - 6, class: 'middle' }, '0'),
      !complete && upright(middle, zero - 20, PARTIAL),
    ]
  const height = Math.max(2, Math.abs(y(value) - zero))
  return [
    shape(state, value > 0 ? zero - height : zero, height),
    !complete && upright(middle, value > 0 ? zero - 6 : bottom - 6, PARTIAL),
  ]
}

/** The axis: the zero line, and the limits of the scale in words. */
function axis({ max, min, y }: Scale, unit: string) {
  const rule = (name: string, at: number) =>
    svg('line', { class: name, x1: 0, x2: '100%', y1: at, y2: at })
  return svg(
    'g',
    { 'aria-hidden': 'true' },
    svg(
      'pattern',
      {
        id: 'no-data',
        width: 6,
        height: 6,
        patternUnits: 'userSpaceOnUse',
        patternTransform: 'rotate(45)',
      },
      svg('rect', { class: 'hatch', width: 2, height: 6 }),
    ),
    rule('top-line', TOP),
    max > 0 && svg('text', { x: 0, y: TOP - 6 }, amount(max, unit)),
    min < 0 && svg('text', { x: 0, y: TOP + PLOT + 14 }, amount(min, unit)),
    rule('zero-line', y(0)),
  )
}

const moves: Record<string, (i: number, last: number) => number> = {
  ArrowLeft: (i) => Math.max(0, i - 1),
  ArrowRight: (i, last) => Math.min(last, i + 1),
  Home: () => 0,
  End: (_, last) => last,
}

/** One Tab stop leads to the bars, and the arrow keys go from bar to bar. */
function makeReadable(drawing: SVGElement, bars: SVGElement[], read: (index: number) => void) {
  bars.forEach((bar, i) => {
    bar.addEventListener('focus', () => read(i))
    bar.addEventListener('click', () => bar.focus())
  })
  drawing.addEventListener('keydown', (event) => {
    const move = moves[event.key]
    const from = bars.findIndex((bar) => bar === document.activeElement)
    if (!move || from < 0) return
    event.preventDefault()
    bars[move(from, bars.length - 1)]!.focus()
  })
}

/** The bars of a story, and the bar that the owner reads. */
export function chart(
  summary: Summary,
  range: Range,
  today: string,
  selected: number,
  select: (index: number) => void,
): HTMLElement {
  const { bins, unit, title } = summary
  const scale = scaleOf(summary)
  const width = 100 / bins.length
  const names = binNames(bins, range, today).map(
    (name, i) => `${name}: ${valueText(bins[i]!, unit)}`,
  )
  const labelY = TOP + PLOT + (scale.min < 0 ? 32 : 18)
  // Labels of two digits are wider than a bin of a month on a small screen.
  const isDense = bins.length > 12
  const nodes = bins.map((bin, i) =>
    svg(
      'g',
      {
        class: 'bin',
        id: `bin-${i}`,
        role: 'option',
        'aria-label': names[i],
        'aria-selected': String(i === selected),
        tabindex: i === Math.max(0, selected) ? 0 : -1,
      },
      svg('rect', { class: 'hit', x: `${width * i}%`, width: `${width}%`, height: labelY + 8 }),
      ...markOf(bin, scale, width * i, width),
      (!isDense || i % 2 === 0) &&
        svg('text', { x: `${width * (i + 0.5)}%`, y: labelY, class: 'middle' }, bin.label),
    ),
  )
  const hint = 'Select a bar to read it. With a keyboard, use the arrow keys.'
  const detail = el('p', { class: 'detail' }, names[selected] ?? hint)
  const read = (index: number) => {
    nodes.forEach((node, i) => {
      node.setAttribute('aria-selected', String(i === index))
      node.setAttribute('tabindex', i === index ? '0' : '-1')
    })
    detail.textContent = names[index]!
    select(index)
  }
  const drawing = svg(
    'svg',
    {
      class: isDense ? 'chart dense' : 'chart',
      height: labelY + 8,
      role: 'listbox',
      'aria-orientation': 'horizontal',
      'aria-label': `${title}, by ${binSpan(range)}`,
    },
    axis(scale, unit),
    ...nodes,
  )
  makeReadable(drawing, nodes, read)
  return el('div', { class: 'figure' }, drawing, detail)
}

/** The same bins as text. */
export function table({ bins, unit, title }: Summary, range: Range, today: string): HTMLElement {
  const span = binSpan(range)
  const names = binNames(bins, range, today)
  const row = (bin: Bin, i: number) =>
    el(
      'tr',
      { class: bin.value === null && 'empty' },
      el('th', { scope: 'row' }, names[i]),
      el('td', {}, valueText(bin, unit)),
    )
  return el(
    'table',
    {},
    el('caption', {}, `${title}, ${rangeText(range)}`),
    el(
      'thead',
      {},
      el('tr', {}, el('th', { scope: 'col' }, capital(span)), el('th', { scope: 'col' }, 'Value')),
    ),
    el('tbody', {}, ...bins.map(row)),
  )
}
