import { describe, expect, it } from 'vitest'
import { reduceDay, type Fact } from '../src/measure.ts'
import { summarize, type SummarizeOptions } from '../src/stories.ts'
import { windowFor, type Period } from '../src/time.ts'

const zone = 'Europe/Brussels'
const HOUR = 3600
const DAY = 24 * HOUR
const at = (day: string, time = '00:00') =>
  Temporal.PlainDateTime.from(`${day}T${time}`).toZonedDateTime(zone).epochMilliseconds

describe('summarize', () => {
  const fact = (metric: string, date: string, numerator: number | null, rest = {}): Fact => ({
    metric,
    date,
    mappingVersion: 1,
    numerator,
    denominator: null,
    validSeconds: numerator === null ? 0 : DAY,
    expectedSeconds: DAY,
    quality: numerator === null ? 'missing' : 'observed',
    ...rest,
  })
  const week = Array.from({ length: 7 }, (_, i) => `2026-12-${14 + i}`)
  const summary = (
    facts: Fact[],
    options?: SummarizeOptions,
    period: Period = 'week',
    day = '2026-12-14',
    until = '2026-12-21',
  ) =>
    new Map(
      summarize(facts, period, windowFor(day, period, zone, until), options).map((s) => [s.id, s]),
    )
  const values = (s: { bins: { value: number | null }[] } | undefined) =>
    s?.bins.map((b) => b.value)

  it('sums days and keeps an absent day missing in bins and coverage', () => {
    const facts = week.slice(1).map((d) => fact('presence:office', d, 1.25 * HOUR))
    const s = summary(facts, {
      sources: { 'presence:office': 'Desk sensor' },
      lastImport: '2026-12-21T03:15:00+01:00',
    }).get('presence:office')
    expect(s).toEqual({
      id: 'presence:office',
      title: 'Office presence',
      value: 7.5,
      unit: 'h',
      bins: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((label, i) => ({
        label,
        value: i ? 1.3 : null,
        complete: i > 0,
      })),
      coverage: 85.7,
      source: 'Desk sensor',
      quality: 'observed',
      lastImport: '2026-12-21T03:15:00+01:00',
      previous: null,
      previousEstimated: false,
      exact: true,
    })
  })

  it('tells whether the value is exact', () => {
    const share = (below: number) =>
      summary([fact('air:office', '2026-12-14', below, { denominator: 100_000 })]).get('air:office')
    expect([0, 1, 50_000, 99_999, 100_000].map((n) => [share(n)?.value, share(n)?.exact])).toEqual([
      [0, true],
      [0, false],
      [50, true],
      [100, false],
      [100, true],
    ])
  })

  it('titles stories from scope labels', () => {
    const facts = ['grid', 'cycles:washer', 'motionNights:back_hall'].map((m) =>
      fact(m, '2026-12-14', 1),
    )
    const titles = [...summary(facts, { labels: { washer: 'Laundry' } }).values()].map(
      (s) => s.title,
    )
    expect(titles).toEqual(['Back hall motion nights', 'Grid electricity', 'Laundry'])
  })

  it('leaves missing years of a decade blank and ignores facts outside the window', () => {
    const facts = [
      fact('grid', '2019-12-31', 99),
      fact('grid', '2024-05-01', 10),
      fact('grid', '2026-05-01', 5),
    ]
    const s = summary(facts, {}, 'decade').get('grid')
    expect(s?.value).toBe(15)
    expect(s?.bins.map((b) => [b.label, b.value])).toEqual([
      ['2020', null],
      ['2021', null],
      ['2022', null],
      ['2023', null],
      ['2024', 10],
      ['2025', null],
      ['2026', 5],
    ])
  })

  it('divides summed components rather than averaging percentages', () => {
    const facts = [
      fact('air:office', '2026-12-14', 1000, { denominator: 1000, validSeconds: 1000 }),
      fact('air:office', '2026-12-15', 0, { denominator: 3000, validSeconds: 3000 }),
    ]
    expect(summary(facts).get('air:office')).toMatchObject({ value: 25, unit: '%' })
  })

  it('needs both denominators for an air gap', () => {
    const gap = (date: string, occupied: [number, number], clear: [number, number]) => [
      fact('airGap.occupied:office', date, occupied[0], { denominator: occupied[1] }),
      fact('airGap.clear:office', date, clear[0], { denominator: clear[1] }),
    ]
    const facts = [
      ...gap('2026-12-14', [8000, 10], [15000, 30]),
      ...gap('2026-12-15', [30000, 30], [0, 0]),
    ]
    const s = summary(facts).get('airGap:office')
    expect(s).toMatchObject({ title: 'Office air gap', value: 450, unit: 'ppm', coverage: 28.6 })
    expect(values(s)?.slice(0, 2)).toEqual([300, null])
  })

  it('breaks a quiet streak on unknown, partial, estimated and pressed days', () => {
    const quiet = (rest: Fact[]) => summary(rest).get('quiet')
    const zeros = (...dates: number[]) => dates.map((d) => fact('doorbell', week[d]!, 0))
    expect(quiet(zeros(0, 1, 3, 4, 5))?.value).toBe(3)
    expect(quiet([...zeros(0, 1, 3), fact('doorbell', week[2]!, null)])?.value).toBe(2)
    expect(
      quiet([...zeros(0, 1, 3), fact('doorbell', week[2]!, 0, { validSeconds: DAY - 1 })])?.value,
    ).toBe(2)
    expect(
      quiet([...zeros(0, 1, 3), fact('doorbell', week[2]!, 0, { quality: 'estimated' })]),
    ).toMatchObject({ value: 2, quality: 'observed' })
    expect(quiet([...zeros(0, 1, 3), fact('doorbell', week[2]!, 1)])?.value).toBe(2)
    expect(quiet([fact('doorbell', week[2]!, 1)])?.value).toBe(0)
    expect(quiet([fact('doorbell', week[2]!, null)])).toMatchObject({
      value: null,
      quality: 'missing',
    })
  })

  it.each([
    ['grid', 'gridNight'],
    ['flap', 'flapNight'],
  ])('takes the overnight share of %s only from days with a complete night', (total, night) => {
    const share = (date: string, part: number | null, whole: number, nightSeconds: number) => [
      fact(total, date, whole),
      fact(night, date, part, {
        denominator: whole,
        validSeconds: nightSeconds,
        expectedSeconds: 5 * HOUR,
      }),
    ]
    const s = summary([
      ...share('2026-12-14', 2, 10, 5 * HOUR),
      ...share('2026-12-15', null, 90, 0),
      ...share('2026-12-16', 1, 90, 4 * HOUR),
    ]).get(night)
    expect(s).toMatchObject({ value: 20, unit: '%', coverage: 14.3 })
    expect(values(s)?.slice(0, 3)).toEqual([20, null, null])
  })

  it.each([
    ['grid', 'gridNight'],
    ['flap', 'flapNight'],
  ])('leaves a day with a partial %s total out of the overnight share', (total, night) => {
    const facts = [
      fact(total, '2026-12-14', 6, { validSeconds: 6 * HOUR }),
      fact(night, '2026-12-14', 5, {
        denominator: 6,
        validSeconds: 5 * HOUR,
        expectedSeconds: 5 * HOUR,
      }),
    ]
    expect(summary(facts).get(night)).toMatchObject({
      value: null,
      coverage: 0,
      quality: 'missing',
    })
  })

  it('does not take a part of a day for the whole day', () => {
    const part = (from: string, to: string, role: string, value: string) =>
      reduceDay({ start: at('2026-12-14', from), end: at(to), zone, period: 'day' }, [
        { at: at('2026-12-14', from), role, value, id: 'first' },
      ])
    const doorbell = summary(part('10:00', '2026-12-15', 'doorbell', 'available'))
    expect(doorbell.get('quiet')).toMatchObject({ value: null, coverage: 0 })
    expect(doorbell.get('doorbell')).toMatchObject({ value: 0, coverage: 8.3 })
    expect(doorbell.get('doorbell')?.bins[0]).toEqual({ label: 'Mon', value: 0, complete: false })

    const motion = summary(part('04:00', '2026-12-15', 'motion', 'off')).get('motionNights')
    expect(motion).toMatchObject({ value: 0, coverage: 2.9 })
    expect(motion?.bins[0]?.complete).toBe(false)

    const flap = part('04:00', '2026-12-15', 'flap', 'off')
    expect(summary(flap).get('flapNight')).toMatchObject({ coverage: 0, quality: 'missing' })
  })

  it('marks a bin complete only when every day in it is', () => {
    const days = Array.from({ length: 61 }, (_, i) =>
      Temporal.PlainDate.from('2026-10-01').add({ days: i }).toString(),
    )
    const facts = days.map((d) =>
      fact('grid', d, 1, d === '2026-10-25' ? { validSeconds: 25 * HOUR } : {}),
    )
    const complete = (f: Fact[]) =>
      summary(f, {}, 'quarter', '2026-10-01', '2026-12-01')
        .get('grid')
        ?.bins.map((b) => b.complete)
    expect(complete(facts)).toEqual([true, true])
    expect(complete(facts.slice(0, -1))).toEqual([true, false])
  })

  it('reports estimates and absent evidence', () => {
    const estimated = fact('cycles:washer', '2026-12-15', 1, { quality: 'estimated' })
    expect(
      summary([fact('cycles:washer', '2026-12-14', 1), estimated]).get('cycles:washer')?.quality,
    ).toBe('estimated')
    expect(summary([fact('grid', '2026-12-14', null)]).get('grid')).toMatchObject({
      value: null,
      coverage: 0,
      quality: 'missing',
    })
  })

  it('keeps mapping versions separate', () => {
    const facts = [
      fact('grid', '2026-12-14', 5),
      fact('grid', '2026-12-15', 7, { mappingVersion: 2 }),
    ]
    const s = summary(facts, { previous: [] })
    expect([...s.keys()]).toEqual(['grid', 'grid@1'])
    expect(s.get('grid')?.value).toBe(7)
    expect(s.get('grid@1')).toMatchObject({
      value: 5,
      title: 'Grid electricity (earlier setup, version 1)',
    })
  })

  it('keeps the label of an earlier setup when the window has no days of the present one', () => {
    const earlier = fact('grid', '2026-12-14', 5)
    const s = summary([earlier], { versions: { grid: 2 } })
    expect([...s.keys()]).toEqual(['grid@1'])
    expect(s.get('grid@1')?.title).toBe('Grid electricity (earlier setup, version 1)')
    expect([...summary([earlier], { versions: { grid: 1 } }).keys()]).toEqual(['grid'])
  })

  describe('previous', () => {
    const current = week.map((d) => fact('grid', d, 2))
    const before = Array.from({ length: 7 }, (_, i) =>
      fact('grid', `2026-12-${String(7 + i).padStart(2, '0')}`, 1),
    )
    const previous = (facts: Fact[], past?: Fact[]) =>
      summary(facts, { previous: past }).get('grid')?.previous

    it('compares two complete windows', () => {
      expect(previous(current, before)).toBe(7)
    })

    it('is null without facts or with an incomplete day in either window', () => {
      const partial = { ...before[0]!, validSeconds: DAY - 1 }
      expect(previous(current)).toBeNull()
      expect(previous(current, before.slice(1))).toBeNull()
      expect(previous(current, [partial, ...before.slice(1)])).toBeNull()
      expect(previous(current.slice(1), before)).toBeNull()
    })

    it('tells that the earlier window is an estimate, also in part', () => {
      const isEstimated = (past: Fact[]) =>
        summary(current, { previous: past }).get('grid')?.previousEstimated
      const estimated = { ...before[0]!, quality: 'estimated' } as const
      expect(isEstimated(before)).toBe(false)
      expect(isEstimated([estimated, ...before.slice(1)])).toBe(true)
      // Without a comparison there is nothing to tell.
      expect(isEstimated([estimated])).toBe(false)
    })

    it('is null across mapping versions', () => {
      expect(
        previous(
          current.map((f) => ({ ...f, mappingVersion: 2 })),
          before,
        ),
      ).toBeNull()
    })
  })
})
