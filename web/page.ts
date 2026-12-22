import { baseOf } from '../src/catalogue.ts'
import type { Status } from '../src/store.ts'
import type { Summary } from '../src/stories.ts'
import type { Period } from '../src/time.ts'
import type { Api, Recap } from './api.ts'
import { captionOf, firstImport, noData, type Caption } from './captions.ts'
import { dayCount, type Range } from './format.ts'
import { titleOf } from './samples.ts'

/** A period, and a date in it. An empty anchor is today. */
export type View = { period: Period; anchor: string }

/** A story of the picker. Without a summary, it has no data for these dates. */
export type Entry = { id: string; title: string; summary: Summary | null }

/** The second step of a deletion. */
export type Confirm = { id: string } | { reset: true; sure: boolean }

export type Page = {
  api: Api
  /** Opens the wizard. */
  setup: (() => void) | undefined
  /** The last good reply. It stays on the page while a new one loads, or when that fails. */
  recap: Recap | null
  /** What `recap` shows. */
  shown: View
  /** What the owner asked for last. */
  wanted: View
  loading: boolean
  problem: string
  /** Grows with each request, so that a late reply to an earlier one can be discarded. */
  turn: number
  /** Leads to the next look at an import that runs. */
  timer: ReturnType<typeof setTimeout> | undefined
  /** A summary id. It stays when the new dates have no such story. */
  selected: string
  expanded: boolean
  /** The bar that the owner read last, or -1. */
  bin: number
  confirm: Confirm | null
  /** An action of the owner runs. */
  busy: boolean
  /** Why the last action failed, or empty. */
  failure: string
  /** The stories of the last deletion, or empty. */
  deleted: string[]
  draw: () => void
  /** False after another page took the place of this one. */
  isOpen: () => boolean
  say: (text: string) => void
  /** Goes to another view. */
  go: (view: View) => void
  /** Asks for a view. The message is for a screen reader. */
  load: (view: View, message?: string) => Promise<void>
}

/** The summaries in the order of the reply. Then the stories without one, also the selected one. */
export function entriesOf({ stories, ids, removed }: Recap, selected: string): Entry[] {
  const entries: Entry[] = stories.map((s) => ({ id: s.id, title: s.title, summary: s }))
  for (const id of [...ids, ...removed, ...(selected ? [baseOf(selected)] : [])])
    if (!entries.some((e) => e.id === id)) entries.push({ id, title: titleOf(id), summary: null })
  return entries
}

/** The selected story. An earlier setup without data gives its place to the present one. */
export const currentOf = (entries: Entry[], selected: string) =>
  entries.find((e) => e.id === selected) ??
  entries.find((e) => e.id === baseOf(selected)) ??
  entries[0]

/** The dates with completed days, or null before the first one. */
export const rangeOf = ({ period, from, to }: Recap): Range | null =>
  to === null ? null : { period, from, to }

/** No import is done yet, also not in part, and one starts soon or runs. */
const isFirstImport = ({ state, lastImport, failedDates }: Status) =>
  (state === 'connecting' || state === 'collecting') && !lastImport && !failedDates.length

/** The service will soon have something else to tell, without an action of the owner. */
export const isWaiting = ({ demo, status }: Recap) =>
  !demo && (status.state === 'connecting' || isFirstImport(status))

export function tell(recap: Recap, { id, summary }: Entry): Caption {
  const range = rangeOf(recap)
  if (range && summary) return captionOf(summary, dayCount(range))
  // The history of a removed story is not read.
  if (range)
    return isFirstImport(recap.status) && recap.ids.includes(baseOf(id)) ? firstImport : noData
  // Tomorrow has a day of this story only when the collection of it runs now.
  return recap.status.state === 'collecting' && recap.ids.includes(baseOf(id))
    ? {
        headline: 'Collecting…',
        text: `The first day of this ${recap.period} is not complete yet. Come back tomorrow.`,
      }
    : {
        headline: 'No completed day yet',
        text: `This ${recap.period} has no completed day yet.`,
      }
}
