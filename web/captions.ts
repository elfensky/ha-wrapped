import { baseOf, needs, split } from '../src/catalogue.ts'
import type { Summary } from '../src/stories.ts'
import { amount, capital, round } from './format.ts'
import { placeOf } from './samples.ts'

export type Caption = { headline: string; text: string }

type Told = {
  value: number
  /** The value with its unit, and with 'about' where a rounded value would read as exact. */
  n: string
  /** The room or the appliance of the story. */
  name: string
  /** A sentence with the daily average, or empty when it would not be true. */
  average: string
}

type Story = {
  tell: (told: Told) => Caption
  /** What the value adds, counts or divides by. */
  basis: string
}

const NIGHT = 'between 00:00 and 05:00'
// A small value rounds to 0, so 0 does not prove that there was none.
const ZERO = 'The measured value rounds to 0.'

const stories: Record<string, Story> = {
  presence: {
    tell: ({ value, n, name }) => ({
      headline: `${name} clocked ${n} of presence.`,
      text: value
        ? 'A sensor reported presence for that long. It cannot tell who was there, and a pet can trigger it.'
        : ZERO,
    }),
    basis: 'Adds the hours with presence in the measured time.',
  },
  motionNights: {
    tell: ({ value, n }) => ({
      headline: value ? `${n} with motion.` : 'No motion measured at night.',
      text: value
        ? `Something moved ${NIGHT}. The sensor cannot tell who, or for how long.`
        : `The sensor reported no motion ${NIGHT} in the measured time.`,
    }),
    basis: `Counts nights with motion in the measured time ${NIGHT}.`,
  },
  grid: {
    tell: ({ value, n, average }) => ({
      headline: `${n} from the grid.`,
      text: value ? `${average}The meter cannot tell which appliance used it.` : ZERO,
    }),
    basis: 'Adds the import in the measured time.',
  },
  gridNight: {
    tell: ({ n }) => ({
      headline: `${n} of the grid import came overnight.`,
      text: `That is the measured share ${NIGHT}. A high share does not prove waste.`,
    }),
    basis: `Divides the import ${NIGHT} by the import of the whole day. Only complete days count.`,
  },
  air: {
    tell: ({ n, name }) => ({
      headline: `${name} stayed below 1,000 ppm for ${n} of the measured time.`,
      text: 'This is about CO₂ only. The sensor cannot tell anything about other pollutants.',
    }),
    basis: 'Divides the hours below 1,000 ppm by the hours measured, not by all hours.',
  },
  airGap: {
    tell: ({ value, n, name }) => ({
      headline: value
        ? `${name} CO₂ was ${amount(Math.abs(value), 'ppm')} ${value > 0 ? 'higher' : 'lower'} with presence.`
        : `${name} CO₂ had a gap of ${n}.`,
      text: 'This compares the measured averages with and without presence. It does not prove the cause.',
    }),
    basis:
      'Subtracts the average over the hours measured without presence from the average with presence. It needs both.',
  },
  cycles: {
    tell: ({ value, name }) => ({
      headline: !value
        ? `${name}: no run measured.`
        : `${name} ran ${value === 1 ? 'once' : `${value.toLocaleString('en-US')} times`}.`,
      text: 'This counts each time that a run ended. It cannot tell whether the program finished.',
    }),
    basis: 'Counts each run that ended.',
  },
  doorbell: {
    tell: ({ value, n }) => ({
      headline: value
        ? `${n.replace('presses', 'rings').replace('press', 'ring')} at the door.`
        : 'No ring measured.',
      text: value
        ? 'One impatient thumb can make several. A press does not prove a visit or a delivery.'
        : 'The doorbell reported no press in the measured time. Somebody can still have knocked.',
    }),
    basis: 'Counts presses in the measured time.',
  },
  quiet: {
    tell: ({ value }) => ({
      headline: !value
        ? 'No quiet day measured.'
        : value === 1
          ? '1 quiet day.'
          : `${value} quiet days in a row.`,
      text: value
        ? 'This is the longest run without a press. It does not prove that nobody came.'
        : 'Each day that this story can use had a press.',
    }),
    basis:
      'Counts days in a row, from the complete days with a live connection. Any other day ends the run.',
  },
  flap: {
    tell: ({ value, n, average }) => ({
      headline: value
        ? `${n.replace('opening', 'swing')} of the flap.`
        : 'No swing of the flap measured.',
      text: `${average}One opening is not always one visit.`,
    }),
    basis: 'Counts openings in the measured time.',
  },
  flapNight: {
    tell: ({ n }) => ({
      headline: `${n} of the flap openings came overnight.`,
      text: `That is the measured share ${NIGHT}. One opening is not always one visit.`,
    }),
    basis: `Divides the openings ${NIGHT} by those of the whole day. Only complete days count.`,
  },
}

const kindOf = (id: string) => split(baseOf(id))[0]
export const basisOf = (id: string) => stories[kindOf(id)]!.basis
export const limitOf = (id: string) => needs[kindOf(id)]!.shows

const isWhole = ({ bins }: Summary) => bins.every((bin) => bin.complete)

/** For a story without a summary. */
export const noData: Caption = {
  headline: 'No data for these dates',
  text: 'This story has no stored data for these dates.',
}

/** For a story without a summary, before the first import is done. */
export const firstImport: Caption = {
  headline: 'The first import runs…',
  text: 'HA Wrapped reads the history of Home Assistant. Days appear when it is done.',
}

/** The headline and the sentence of a story over a number of days. They say only what it proves. */
export function captionOf(summary: Summary, days: number): Caption {
  const { id, value, unit, exact } = summary
  // Days that the story cannot use do not add to the coverage, so 0% does not mean unmeasured.
  if (value === null)
    return {
      headline: 'Not enough data for these dates',
      text: 'These dates do not have all that this story needs.',
    }
  const daily = days > 1 && isWhole(summary) ? round(value / days) : 0
  const n = amount(value, unit)
  // A share or a gap at its limit reads as 'none' or 'all'.
  const isAbout = !exact && (unit === '%' ? value === 0 || value === 100 : unit === 'ppm' && !value)
  const { headline, text } = stories[kindOf(id)]!.tell({
    value,
    n: isAbout ? `about ${n}` : n,
    name: placeOf(baseOf(id)) || 'The home',
    average: daily ? `That is ${amount(daily, unit)} a day on average. ` : '',
  })
  return { headline: capital(headline), text: isAbout ? `The value rounds to ${n}. ${text}` : text }
}

/** Rounded down, because an incomplete measurement must never read as a complete one. */
export function coverageOf(summary: Summary): string {
  const { coverage, bins } = summary
  const percent = Math.floor(isWhole(summary) ? coverage : Math.min(coverage, 99))
  if (percent > 0) return `${percent}%`
  return coverage > 0 || bins.some((bin) => bin.value !== null) ? 'less than 1%' : '0%'
}

/** Empty without a value. */
export function comparisonOf(summary: Summary): string {
  const { value, previous, previousEstimated, unit } = summary
  if (value === null) return ''
  if (previous === null)
    return isWhole(summary)
      ? 'No comparison. The period before has no full data for the same number of days.'
      : 'No comparison. It needs full data for these dates.'
  const change = round(value - previous)
  const note = previousEstimated ? ' The number for those days is an estimate.' : ''
  if (!change) return `About the same as on the same days before.${note}`
  const size = amount(Math.abs(change), unit === '%' ? 'points' : unit)
  return `${size} ${change > 0 ? 'more' : 'less'} than the same days before.${note}`
}

/** The index of the only highest value among two or more complete bins, or -1. */
export function highestOf({ bins }: Summary): number {
  const values = bins.flatMap((b) => (b.complete && b.value !== null ? [b.value] : []))
  const top = Math.max(...values)
  if (values.length < 2 || values.filter((v) => v === top).length > 1) return -1
  return bins.findIndex((b) => b.complete && b.value === top)
}
