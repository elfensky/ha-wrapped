// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import type { Summary } from '../src/stories.ts'
import type { Period } from '../src/time.ts'
import { chart, table } from '../web/chart.ts'
import { bars, cell, root, summary, text } from './fake-recap.ts'

type Bin = Summary['bins'][number]
const bin = (label: string, value: number | null, complete = value !== null): Bin => ({
  label,
  value,
  complete,
})
const week = [bin('Mon', 5.2), bin('Tue', 0), bin('Wed', null), bin('Thu', 2, false)]
let picked: number[]

function draw(
  bins: Bin[],
  more: Partial<Summary> = {},
  period: Period = 'week',
  selected = -1,
  today = '2027-01-01',
) {
  const s = summary('presence:Office', { bins, ...more })
  const range = { period, from: '2026-12-01', to: '2026-12-31' }
  const select = (i: number) => picked.push(i)
  root.replaceChildren(chart(s, range, today, selected, select), table(s, range, today))
}
const shape = (i: number) => bars()[i]!.querySelector('.mark')!
const size = (i: number, name: string) => Number(shape(i).getAttribute(name))
const level = (line: string) => Number(root.querySelector(line)!.getAttribute('y1'))
const detail = () => text(root.querySelector('.detail'))
const key = (name: string) =>
  document.activeElement!.dispatchEvent(
    new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }),
  )
const selectedBar = () => bars().findIndex((b) => b.getAttribute('aria-selected') === 'true')

beforeEach(() => {
  picked = []
})

describe('the chart', () => {
  it('tells apart a value, a zero, a missing and an incomplete bin, also without colour', () => {
    draw(week)
    expect(bars().map((b) => b.getAttribute('aria-label'))).toEqual([
      'Mon: 5.2 hours',
      'Tue: 0 hours',
      'Wed: No data',
      'Thu: 2 hours, Partial',
    ])
    expect(bars().map((_, i) => shape(i).getAttribute('class'))).toEqual([
      'mark',
      'mark zero',
      'mark missing',
      'mark partial',
    ])
    expect(bars().map((b) => [...b.querySelectorAll('text')].map(text))).toEqual([
      ['Mon'],
      ['0', 'Tue'],
      ['No data', 'Wed'],
      ['Partial', 'Thu'],
    ])
    expect(shape(2).getAttribute('fill')).toMatch(/^url\(#/)
    expect(size(1, 'height')).toBeLessThan(5)
  })

  it('marks a zero of an incomplete bin as both', () => {
    draw([bin('Mon', 0, false)])
    expect([...bars()[0]!.querySelectorAll('text')].map(text)).toEqual(['0', 'Partial', 'Mon'])
  })

  it('shows a small value as more than nothing', () => {
    draw([bin('Mon', 1000), bin('Tue', 0.1)])
    expect(size(1, 'height')).toBeGreaterThanOrEqual(2)
    expect(shape(1).getAttribute('class')).toBe('mark')
  })

  it('draws a negative gap below the zero line', () => {
    draw([bin('Mon', 100), bin('Tue', -50), bin('Wed', 0)], { unit: 'ppm' })
    const zero = level('.zero-line')
    expect(size(0, 'y') + size(0, 'height')).toBeCloseTo(zero)
    expect(size(1, 'y')).toBeCloseTo(zero)
    expect(size(0, 'height')).toBeCloseTo(2 * size(1, 'height'))
    expect(text(root.querySelector('.chart'))).toContain('-50 ppm')
  })

  it('keeps the state of an incomplete bin inside of the drawing', () => {
    // 'Partial' is about 40 pixels long, and goes up from its start.
    const starts = () =>
      [...root.querySelectorAll('.upright')].map((n) => Number(n.getAttribute('y')))
    for (const [first, second] of [
      [0, -5],
      [1, -5],
      [-5, -1],
      [5, 0],
    ]) {
      draw([bin('Mon', first!, false), bin('Tue', second!, false)], { unit: 'ppm' })
      expect(starts()).toHaveLength(2)
      for (const y of starts()) expect(y).toBeGreaterThanOrEqual(42)
    }
  })

  it('uses the whole of 100% for a share', () => {
    draw([bin('Mon', 50), bin('Tue', 25)], { unit: '%' })
    expect(size(0, 'height')).toBeCloseTo((level('.zero-line') - level('.top-line')) / 2)
  })

  it.each([
    ['only zeros', [bin('Mon', 0), bin('Tue', 0)]],
    ['no value', [bin('Mon', null)]],
    ['only negative values', [bin('Mon', -3), bin('Tue', -1)]],
  ])('draws finite shapes for %s', (_, bins) => {
    draw(bins)
    for (const node of root.querySelectorAll('.chart *'))
      for (const { value } of node.attributes) expect(value).not.toMatch(/NaN|Infinity/)
  })

  it('fits 31 bins in any width, because the positions are parts of it', () => {
    const month = Array.from({ length: 31 }, (_, i) => bin(String(i + 1), i))
    draw(month, {}, 'month')
    expect(bars()).toHaveLength(31)
    expect(root.querySelector('.chart')!.hasAttribute('viewBox')).toBe(false)
    const [x, width] = ['x', 'width'].map((name) => shape(30).getAttribute(name)!)
    expect([x!.at(-1), width!.at(-1)]).toEqual(['%', '%'])
    expect(parseFloat(x!) + parseFloat(width!)).toBeLessThanOrEqual(100)
    expect(bars()[13]!.getAttribute('aria-label')).toBe('14 Dec: 13 hours')
  })
})

describe('the keyboard', () => {
  it('reaches the chart with one stop, and reads each bin', () => {
    draw(week)
    const stops = () => bars().filter((b) => b.getAttribute('tabindex') === '0')
    expect(stops()).toEqual([bars()[0]])
    bars()[0]!.focus()
    expect(detail()).toBe('Mon: 5.2 hours')
    for (const [name, index] of [
      ['ArrowRight', 1],
      ['End', 3],
      ['ArrowRight', 3],
      ['ArrowLeft', 2],
      ['Home', 0],
      ['ArrowLeft', 0],
    ] as const) {
      // Otherwise the page scrolls too.
      expect(key(name)).toBe(false)
      expect(document.activeElement).toBe(bars()[index])
      expect(selectedBar()).toBe(index)
      expect(stops()).toEqual([bars()[index]])
    }
    expect(picked.at(-1)).toBe(0)
    expect(key('Tab')).toBe(true)
    expect(document.activeElement).toBe(bars()[0])
  })

  it('finds the bin again that was read before', () => {
    draw(week, {}, 'week', 2)
    expect(selectedBar()).toBe(2)
    expect(detail()).toBe('Wed: No data')
  })

  it('has the same result as a click', () => {
    draw(week)
    bars()[3]!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(detail()).toBe('Thu: 2 hours, Partial')
    expect(document.activeElement).toBe(bars()[3])
  })
})

describe('the last bin', () => {
  const names = () => [
    bars().at(-1)!.getAttribute('aria-label'),
    text([...root.querySelectorAll('tbody tr')].at(-1)),
  ]

  it.each<[Period, string, string]>([
    ['year', 'Dec', '2026-12-31'],
    ['quarter', 'Dec', '2026-12-31'],
    ['decade', '2026', '2026-12-31'],
  ])('of a %s says so far while %s runs', (period, label, today) => {
    draw([bin('Before', 1), bin(label, 2)], {}, period, 1, today)
    expect(names()).toEqual([`${label} so far: 2 hours`, `${label} so far2 hours`])
    expect(detail()).toBe(`${label} so far: 2 hours`)
    expect(bars()[0]!.getAttribute('aria-label')).toBe('Before: 1 hour')
  })

  it.each<[Period, string, string, string]>([
    ['year', 'Dec', '2027-01-01', 'Dec'],
    ['week', 'Thu', '2027-01-01', 'Thu'],
    ['month', '31', '2027-01-01', '31 Dec'],
  ])('of a %s is complete after its end', (period, label, today, name) => {
    draw([bin(label, 2)], {}, period, -1, today)
    expect(names()).toEqual([`${name}: 2 hours`, `${name}2 hours`])
  })
})

describe('the table', () => {
  it('has the same values and states as the chart', () => {
    draw(week)
    expect(['Mon', 'Tue', 'Wed', 'Thu'].map((d) => text(cell(d)))).toEqual([
      '5.2 hours',
      '0 hours',
      'No data',
      '2 hours, Partial',
    ])
    expect(text(root.querySelector('caption'))).toContain('1–31 Dec 2026')
    expect([...root.querySelectorAll('thead th')].map(text)).toEqual(['Day', 'Value'])
  })
})
