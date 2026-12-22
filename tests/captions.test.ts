// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import type { Summary } from '../src/stories.ts'
import { captionOf, comparisonOf, coverageOf, highestOf } from '../web/captions.ts'
import { scene, sceneOf, scenes, type Scene } from '../web/scenes.ts'
import { click, dates, fact, home, open, page, root, STORIES, summary, text } from './fake-recap.ts'

const units: Record<string, string> = {
  presence: 'h',
  motionNights: 'nights',
  grid: 'kWh',
  gridNight: '%',
  air: '%',
  airGap: 'ppm',
  cycles: 'loads',
  doorbell: 'presses',
  quiet: 'days',
  flap: 'openings',
  flapNight: '%',
}
const caption = (id: string, value: number | null, more: Partial<Summary> = {}, days = 6) =>
  captionOf(summary(id, { value, unit: units[id.split(':')[0]!], ...more }), days)
const bins = (...values: (number | null)[]): Summary['bins'] =>
  values.map((value, i) => ({ label: String(i + 1), value, complete: value !== null }))

describe('a caption', () => {
  it.each([
    ['presence:Office', 35, 'Office clocked 35 hours of presence.'],
    ['motionNights:living_room', 2, '2 nights with motion.'],
    ['grid', 98.7, '98.7 kWh from the grid.'],
    ['gridNight', 17, '17% of the grid import came overnight.'],
    ['air:Office', 71, 'Office stayed below 1,000 ppm for 71% of the measured time.'],
    ['airGap:Office', 260, 'Office CO₂ was 260 ppm higher with presence.'],
    ['airGap:Office', -20, 'Office CO₂ was 20 ppm lower with presence.'],
    ['cycles:Washer', 3, 'Washer finished 3 loads.'],
    ['doorbell', 3, '3 rings at the door.'],
    ['quiet', 4, '4 quiet days in a row.'],
    ['flap', 1062, '1,062 swings of the flap.'],
    ['flapNight', 15, '15% of the flap openings came overnight.'],
  ])('of %s with %d', (id, value, headline) => {
    expect(caption(id, value).headline).toBe(headline)
  })

  it.each([
    ['presence:Office', 'Office clocked 1 hour of presence.'],
    ['motionNights:Office', '1 night with motion.'],
    ['cycles:Washer', 'Washer finished 1 load.'],
    ['doorbell', '1 ring at the door.'],
    ['quiet', '1 quiet day.'],
    ['flap', '1 swing of the flap.'],
  ])('of %s is singular for one', (id, headline) => {
    expect(caption(id, 1).headline).toBe(headline)
    expect(caption(id, 1).text).not.toMatch(/\b1 (hours|nights|loads|presses|days|openings)\b/)
  })

  it.each(STORIES)('of %s claims no more than a measured zero', (story) => {
    const { headline, text } = caption(`${story}:Office`, 0)
    expect(headline + text).toMatch(/\b0\b|measured/)
    expect(headline).not.toMatch(/nothing|nobody|never|always/i)
  })

  it('gives a daily average only for more than one day, all fully measured', () => {
    expect(caption('grid', 60).text).toContain('10 kWh a day on average')
    expect(caption('flap', 6).text).toContain('1 opening a day on average')
    expect(caption('grid', 60, {}, 1).text).not.toContain('average')
    expect(caption('grid', 60, { bins: bins(60, null) }).text).not.toContain('average')
  })

  it('says that data is missing, or that it is not enough', () => {
    expect(caption('air:Office', null, { coverage: 0 }).headline).toBe('No data for these dates')
    expect(caption('airGap:Office', null, { coverage: 80 }).headline).toBe(
      'Not enough data for these dates',
    )
  })
})

describe('a comparison', () => {
  const compare = (value: number, previous: number | null, unit: string, own = bins(1, 2)) =>
    comparisonOf(summary('grid', { value, previous, unit, bins: own }))

  it.each([
    [12.3, 10, 'kWh', '2.3 kWh more than the same days before.'],
    [2, 3, 'presses', '1 press less than the same days before.'],
    [71, 75.5, '%', '4.5 percentage points less than the same days before.'],
    [71, 70, '%', '1 percentage point more than the same days before.'],
    [5, 5, 'h', 'The same as on the same days before.'],
    [0, 4, 'h', '4 hours less than the same days before.'],
  ])('of %d with %d %s', (value, previous, unit, expected) => {
    expect(compare(value, previous, unit)).toBe(expected)
  })

  it('says why there is none', () => {
    expect(compare(5, null, 'h', bins(5, null))).toMatch(/^No comparison.+these dates/)
    expect(compare(5, null, 'h')).toMatch(/^No comparison.+before/)
  })
})

describe('measured coverage', () => {
  const partial = [{ label: 'Mon', value: 2, complete: false }]
  it.each([
    [100, bins(1), '100%'],
    [100, partial, '99%'],
    [99.9, partial, '99%'],
    [66.7, partial, '66%'],
    [0.4, partial, 'less than 1%'],
    [0, partial, 'less than 1%'],
    [0, bins(null), '0%'],
  ])('of %d is rounded down', (coverage, own, expected) => {
    expect(coverageOf(summary('grid', { coverage, bins: own }))).toBe(expected)
  })
})

describe('the highest bin', () => {
  const highest = (own: Summary['bins']) => highestOf(summary('grid', { bins: own }))
  const partial = { label: '3', value: 9, complete: false }

  it('is the only maximum of two or more complete bins', () => {
    expect(highest(bins(1, 3, 2))).toBe(1)
    expect(highest(bins(-5, -3))).toBe(1)
    expect(highest(bins(1, 3, 3))).toBe(-1)
    expect(highest(bins(3, null))).toBe(-1)
    expect(highest(bins())).toBe(-1)
  })

  it('is never an incomplete one', () => {
    expect(highest([...bins(1, 2), partial])).toBe(1)
    expect(highest([...bins(1), partial])).toBe(-1)
    expect(highest([partial, ...bins(1, 9)])).toBe(2)
  })
})

describe('the scenes', () => {
  it('have one for the family of every story, hidden from a screen reader', () => {
    expect(STORIES.map((id) => sceneOf(`${id}:Office`))).toEqual([
      ...['room', 'room', 'electricity', 'electricity', 'air', 'air', 'appliance'],
      ...['doorbell', 'doorbell', 'flap', 'flap'],
    ])
    const names = Object.keys(scenes) as Scene[]
    expect(names).toHaveLength(6)
    for (const name of names) {
      const drawing = scene(name)
      expect(drawing.namespaceURI).toBe('http://www.w3.org/2000/svg')
      expect(drawing.getAttribute('aria-hidden')).toBe('true')
      expect(drawing.childElementCount).toBeGreaterThan(5)
      expect(text(drawing)).toBe('')
    }
  })
})

describe('the numbers on the page', () => {
  it('come with an estimate, the coverage, the source, the import and the limits', async () => {
    const more = { quality: 'estimated', validSeconds: 43_200 } as const
    home.facts = dates('2026-12-14', '2026-12-19').map((d) => fact('flap', d, 2, more))
    await open({ ids: ['flap'] })
    expect(page()).toContain('Estimate')
    expect(page()).toContain('50% of the expected time')
    click('See the numbers ↓')
    expect(page()).toContain('Sensor of flap')
    expect(page()).toContain('20 Dec 2026, 03:15')
    expect(page()).toContain('One opening is not always one visit.')
    expect(page()).toMatch(/measured time/)
    expect(root.querySelector('.story .scene')).not.toBeNull()
  })

  it('name the highest day only among those with full data', async () => {
    const [mon, tue, wed] = dates('2026-12-14', '2026-12-16')
    const part = { validSeconds: 60 }
    const facts = [fact('flap', mon!, 2), fact('flap', tue!, 5), fact('flap', wed!, 9, part)]
    await open({ ids: ['flap'], facts })
    click('See the numbers ↓')
    expect(page()).toMatch(/Highest day with full data ?Tue, 5 openings/)
  })

  it('are no estimate when they were observed', async () => {
    await open({ ids: ['flap'], facts: [fact('flap', '2026-12-15', 2)] })
    expect(page()).not.toContain('Estimate')
  })
})
