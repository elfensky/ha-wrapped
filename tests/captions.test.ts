// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import type { Summary } from '../src/stories.ts'
import {
  basisOf,
  captionOf,
  comparisonOf,
  limitOf,
  coverageOf,
  highestOf,
} from '../web/captions.ts'
import { scene, sceneOf, scenes, type Scene } from '../web/scenes.ts'
import {
  bars,
  cell,
  click,
  dates,
  fact,
  headline,
  home,
  open,
  page,
  press,
  root,
  STORIES,
  summary,
  text,
} from './fake-recap.ts'

const units: Record<string, string> = {
  presence: 'h',
  motionNights: 'nights',
  grid: 'kWh',
  gridNight: '%',
  air: '%',
  airGap: 'ppm',
  cycles: 'runs',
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
    ['cycles:Washer', 3, 'Washer ran 3 times.'],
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
    ['cycles:Washer', 'Washer ran once.'],
    ['doorbell', '1 ring at the door.'],
    ['quiet', '1 quiet day.'],
    ['flap', '1 swing of the flap.'],
  ])('of %s is singular for one', (id, headline) => {
    expect(caption(id, 1).headline).toBe(headline)
    expect(caption(id, 1).text).not.toMatch(/\b1 (hours|nights|runs|presses|days|openings)\b/)
  })

  const zeros: Record<string, [headline: string, text: RegExp]> = {
    presence: ['Office clocked 0 hours of presence.', /^The measured value rounds to 0\.$/],
    motionNights: ['No motion measured at night.', /no motion .+ in the measured time\.$/],
    grid: ['0 kWh from the grid.', /^The measured value rounds to 0\.$/],
    gridNight: ['0% of the grid import came overnight.', /^That is the measured share/],
    air: ['Office stayed below 1,000 ppm for 0% of the measured time.', /^This is about CO₂ only/],
    airGap: ['Office CO₂ had a gap of 0 ppm.', /^This compares the measured averages/],
    cycles: ['Office: no run measured.', /each time that a run ended/],
    doorbell: ['No ring measured.', /no press in the measured time/],
    quiet: ['No quiet day measured.', /^Each day that this story can use had a press\.$/],
    flap: ['No swing of the flap measured.', /^One opening is not always/],
    flapNight: ['0% of the flap openings came overnight.', /^That is the measured share/],
  }
  it.each(STORIES)('of %s claims no more than a measured zero', (story) => {
    const { headline, text } = caption(`${story}:Office`, 0)
    expect(headline).toBe(zeros[story]![0])
    expect(text).toMatch(zeros[story]![1])
  })

  it.each([
    ['gridNight', 0, 'About 0% of the grid import came overnight.', '0%'],
    ['gridNight', 100, 'About 100% of the grid import came overnight.', '100%'],
    ['air:Office', 0, 'Office stayed below 1,000 ppm for about 0% of the measured time.', '0%'],
    [
      'air:Office',
      100,
      'Office stayed below 1,000 ppm for about 100% of the measured time.',
      '100%',
    ],
    ['flapNight', 0, 'About 0% of the flap openings came overnight.', '0%'],
    ['airGap:Office', 0, 'Office CO₂ had a gap of about 0 ppm.', '0 ppm'],
  ])('of %s says that %d is rounded, unless it is exact', (id, value, headline, n) => {
    const rounded = caption(id, value, { exact: false })
    expect(rounded.headline).toBe(headline)
    expect(rounded.text).toContain(`The value rounds to ${n}.`)
    const exact = caption(id, value)
    expect(exact.headline + exact.text).not.toMatch(/about \d|rounds/i)
    expect(caption(id, 17, { exact: false }).text).not.toContain('rounds')
  })

  it('of an appliance says what the data proves, and no more', () => {
    expect(caption('cycles:Washer', 3).text).toBe(
      'This counts each time that a run ended. It cannot tell whether the program finished.',
    )
    expect(basisOf('cycles:Washer')).toBe('Counts each run that ended.')
    expect(limitOf('cycles:Washer')).toMatch(/ended.+power plug is an estimate\.$/)
    expect(limitOf('cycles:Washer')).not.toContain('completed')
  })

  it('gives a daily average only for more than one day, all fully measured', () => {
    expect(caption('grid', 60).text).toContain('10 kWh a day on average')
    expect(caption('flap', 6).text).toContain('1 opening a day on average')
    expect(caption('grid', 60, {}, 1).text).not.toContain('average')
    expect(caption('grid', 60, { bins: bins(60, null) }).text).not.toContain('average')
  })

  it.each([0, 80])('without a value never says that nothing was measured, at %d%', (coverage) => {
    expect(caption('airGap:Office', null, { coverage })).toEqual({
      headline: 'Not enough data for these dates',
      text: 'These dates do not have all that this story needs.',
    })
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
    [5, 5, 'h', 'About the same as on the same days before.'],
    [1, 3, 'runs', '2 runs less than the same days before.'],
    [3, 2, 'runs', '1 run more than the same days before.'],
    [0, 4, 'h', '4 hours less than the same days before.'],
  ])('of %d with %d %s', (value, previous, unit, expected) => {
    expect(compare(value, previous, unit)).toBe(expected)
  })

  it.each([
    [7, 5, '2 runs more than the same days before. The number for those days is an estimate.'],
    [5, 5, 'About the same as on the same days before. The number for those days is an estimate.'],
  ])('of %d with an estimate of %d says so', (value, previous, expected) => {
    const more = { value, previous, previousEstimated: true, unit: 'runs', bins: bins(1, 2) }
    expect(comparisonOf(summary('cycles', more))).toBe(expected)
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

describe('days that the story cannot use', () => {
  const week = dates('2026-12-14', '2026-12-19')
  const notEnough = () => {
    expect(headline()).toBe('Not enough data for these dates')
    expect(page()).toContain('These dates do not have all that this story needs.')
    expect(page()).toContain('Measured and used0% of the expected time')
    expect(page()).not.toContain('Nothing was measured')
  }

  it('are not called unmeasured after one hour offline a day', async () => {
    const offline = { validSeconds: 82_800 }
    const facts = week.flatMap((date) => [
      fact('grid', date, 6, offline),
      fact('gridNight', date, 1, { denominator: 6, validSeconds: 18_000, expectedSeconds: 18_000 }),
    ])
    await open({ ids: ['gridNight'], facts })
    notEnough()
  })

  it('are not called unmeasured when they come from imported history', async () => {
    const facts = week.map((date) => fact('doorbell', date, 0, { quality: 'estimated' }))
    await open({ ids: ['quiet'], facts })
    notEnough()
  })

  it('differ from a story without stored data', async () => {
    await open({ ids: ['quiet'] })
    expect(headline()).toBe('No data for these dates')
    expect(page()).toContain('This story has no stored data for these dates.')
  })
})

describe('the numbers on the page', () => {
  it('count runs of an appliance, in the chart and in the table', async () => {
    const facts = [fact('cycles:Washer', '2026-12-14', 1), fact('cycles:Washer', '2026-12-15', 2)]
    await open({ ids: ['cycles:Washer'], facts })
    click('See the numbers ↓')
    expect(cell('Mon').textContent).toBe('1 run')
    expect(cell('Tue').textContent).toBe('2 runs')
    expect(bars()[1]!.getAttribute('aria-label')).toContain('2 runs')
    expect(page()).not.toMatch(/\bloads?\b/)
  })

  it('say so far when the highest month or year still runs', async () => {
    const facts = dates('2026-10-01', '2026-12-19').map((date) =>
      fact('flap', date, date < '2026-12' ? 1 : 9),
    )
    await open({ ids: ['flap'], facts })
    click('See the numbers ↓')
    await press('Quarter')
    expect(page()).toContain('Highest month with full dataDec so far, 171 openings')
    home.facts = home.facts.map((f) => (f.date < '2026-11' ? { ...f, numerator: 9 } : f))
    await press('Year')
    await press('Quarter')
    expect(page()).toContain('Highest month with full dataOct, 279 openings')
  })

  it('call the last month whole on the first day of the next one', async () => {
    const facts = dates('2026-10-01', '2026-11-30').map((date) =>
      fact('flap', date, date < '2026-11' ? 1 : 9),
    )
    await open({ ids: ['flap'], facts, today: '2026-12-01' })
    click('See the numbers ↓')
    await press('Quarter')
    expect(page()).toContain('Highest month with full dataNov, 270 openings')
  })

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
