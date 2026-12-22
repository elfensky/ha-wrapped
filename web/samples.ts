import { split } from '../src/catalogue.ts'
import { capital } from './format.ts'

type Sample = {
  /** The title without a scope, and what follows a scope. Both as in the recap. */
  title: string
  suffix: string
  /** One fictional week. No value comes from the home of the owner. */
  headline: string
  text: string
}

export const samples: Record<string, Sample> = {
  presence: {
    title: 'Presence',
    suffix: ' presence',
    headline: '35 hours in the office',
    text: 'The sensor reported presence for 35 hours. The cat may want credit for a few of those.',
  },
  motionNights: {
    title: 'Motion nights',
    suffix: ' motion nights',
    headline: '2 active nights',
    text: 'Something moved after midnight on Tuesday and on Saturday. Motion cannot tell who.',
  },
  grid: {
    title: 'Grid electricity',
    suffix: ' grid electricity',
    headline: '98.7 kWh from the grid',
    text: 'Friday used 18.2 kWh. That is 29% above the daily average.',
  },
  gridNight: {
    title: 'Overnight grid share',
    suffix: ' overnight grid share',
    headline: '17% overnight',
    text: '16.8 kWh of 98.7 kWh came from the grid before 05:00.',
  },
  air: {
    title: 'Air',
    suffix: ' air',
    headline: '71% below 1,000 ppm',
    text: 'The office stayed below the threshold for 119 of 168 hours.',
  },
  airGap: {
    title: 'Air gap',
    suffix: ' air gap',
    headline: 'A gap of 260 ppm',
    text: 'The office averaged 940 ppm with presence and 680 ppm without it.',
  },
  cycles: {
    title: 'Appliance runs',
    suffix: '',
    headline: '3 runs of the washer',
    text: 'An estimate from the power of a plug. The missing socks remain a mystery.',
  },
  doorbell: {
    title: 'Doorbell',
    suffix: '',
    headline: '3 rings at the door',
    text: 'All three came on Friday. One visitor can press more than once.',
  },
  quiet: {
    title: 'Quiet doorbell days',
    suffix: ' quiet days',
    headline: '4 quiet days',
    text: 'No rings from Monday through Thursday. Three presses followed on Friday.',
  },
  flap: {
    title: 'Pet flap',
    suffix: '',
    headline: '62 swings of the flap',
    text: 'About nine openings a day. One visit can move the flap twice.',
  },
  flapNight: {
    title: 'Overnight flap share',
    suffix: ' overnight share',
    headline: '15% after midnight',
    text: '9 of 62 openings came between midnight and 05:00.',
  },
}

export const sampleOf = (id: string) => samples[split(id)[0]]!

/** The room or the appliance of a story, or empty. */
export const placeOf = (id: string) => capital(split(id)[1].slice(1).replaceAll('_', ' '))

/** The title of a story, such as 'Office air' for 'air:Office'. */
export function titleOf(id: string): string {
  const { title, suffix } = sampleOf(id)
  const place = placeOf(id)
  return place ? place + suffix : title
}
