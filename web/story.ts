import { baseOf } from '../src/catalogue.ts'
import type { Summary } from '../src/stories.ts'
import type { Recap } from './api.ts'
import { basisOf, comparisonOf, coverageOf, highestOf, limitOf } from './captions.ts'
import { chart, table } from './chart.ts'
import { button, el, type Child } from './dom.ts'
import {
  amount,
  binName,
  binSpan,
  dateText,
  isCurrent,
  momentText,
  rangeText,
  type Range,
} from './format.ts'
import { rangeOf, tell, type Entry, type Page } from './page.ts'
import { scene, sceneOf } from './scenes.ts'

/** Pairs of a name and a value. */
export const facts = (...pairs: ([name: string, ...value: Child[]] | false)[]) =>
  el(
    'dl',
    {},
    ...pairs.flatMap((pair) => {
      if (!pair) return []
      const [name, ...value] = pair
      return [el('dt', {}, name), el('dd', {}, ...value)]
    }),
  )

function numbers(p: Page, summary: Summary, range: Range, recap: Recap): HTMLElement {
  const { id, bins, unit, source, lastImport } = summary
  const top = highestOf(summary)
  const best = bins[top]
  // The last bin can hold the days of a month or a year that still runs.
  const runs = top === bins.length - 1 && isCurrent(range, recap.today)
  const remember = (index: number) => {
    p.bin = index
  }
  return el(
    'div',
    { class: 'body', id: 'numbers' },
    el('h2', {}, 'The numbers'),
    el('div', { class: 'numbers' }, chart(summary, range, p.bin, remember), table(summary, range)),
    facts(
      !!best && [
        `Highest ${binSpan(range)} with full data`,
        `${binName(range, best.label)}${runs ? ' so far' : ''}, ${amount(best.value!, unit)}`,
      ],
      ['Calculation', basisOf(id)],
      ['Limits', limitOf(id)],
      ['Source', source || 'Not named'],
      ['Last import', momentText(lastImport, recap.zone)],
    ),
  )
}

/** Dates, coverage and comparison, which the headline must not appear without. */
const evidence = (summary: Summary, range: Range) =>
  el(
    'div',
    { class: 'body evidence' },
    facts(
      ['Dates', rangeText(range)],
      ['Measured and used', `${coverageOf(summary)} of the expected time`],
      summary.value !== null && ['Comparison', comparisonOf(summary)],
    ),
  )

/** One story as a picture with a caption. */
export function story(p: Page, recap: Recap, entry: Entry): Child[] {
  const range = rangeOf(recap)
  const { summary } = entry
  const { headline, text } = tell(recap, entry)
  const name = sceneOf(baseOf(entry.id))
  const { previous } = recap
  const toggle = () => {
    p.expanded = !p.expanded
    p.draw()
  }
  const isOpen = p.expanded && !!range && !!summary
  return [
    el(
      'section',
      { class: `hero story ${name}`, 'aria-label': entry.title },
      el(
        'div',
        { class: 'row' },
        el('b', {}, entry.title),
        summary?.quality === 'estimated' && el('span', { class: 'tag' }, 'Estimate'),
      ),
      el('h1', { tabindex: -1 }, headline),
      el('p', {}, text),
      !range &&
        previous !== null &&
        button(
          `See the previous ${recap.period}`,
          () => p.go({ period: recap.period, anchor: previous }),
          { class: 'choice', id: 'see-previous' },
        ),
      scene(name),
      !!range &&
        !!summary &&
        button(isOpen ? 'Hide the numbers ↑' : 'See the numbers ↓', toggle, {
          class: 'primary',
          id: 'expand',
          'aria-expanded': String(isOpen),
          'aria-controls': isOpen && 'numbers',
        }),
    ),
    !!range && !!summary && evidence(summary, range),
    isOpen && numbers(p, summary, range, recap),
  ]
}

/** The exact dates of the period, also before its first completed day. */
export function datesOf(recap: Recap): string {
  const range = rangeOf(recap)
  return range ? rangeText(range) : `From ${dateText(recap.from)}`
}
