import {
  aliasesOf,
  assignRoles,
  fittingKinds,
  isConfirmed,
  match,
  split,
  withoutStream,
  type Match,
} from '../src/catalogue.ts'
import type { RequestPreview } from '../src/discovery.ts'
import type { Item, Kind } from '../src/ha.ts'
import type { Api, Setup } from './api.ts'
import { titleOf } from './samples.ts'

export type Ai = {
  on: boolean
  provider: string
  prompt: string
  /** The own text of the owner. It replaces the prompt. */
  custom: string
  request: RequestPreview | null
  approved: boolean
  answer: Match[] | null
  /** What the owner waits for, or empty. */
  busy: string
  problem: string
  /** Draws the request again where it is on the page now. */
  paint: () => void
}

export type Wizard = {
  api: Api
  /** As the server sent it. Never changed. */
  setup: Setup
  /** Working copies of `setup.items`, in the same order. */
  items: Item[]
  /** The chosen stories, also those that are not ready now. */
  ids: Set<string>
  step: number
  filter: { text: string; area: string; others: boolean }
  /** Confirmed devices whose answer the owner wants to change. */
  open: Set<Item>
  skipped: Set<Item>
  /** The story of the example in the preview. */
  example: string
  saving: boolean
  problem: string
  ai: Ai
  /** Grows with each edit, so that a late reply to an earlier state can be discarded. */
  revision: number
  go: (step: number) => void
  refresh: () => void
  say: (text: string) => void
  reset: () => void
  save: () => void
}

export const PROMPTS = [
  'Surprise me',
  'Find wasted energy',
  'What about my cat?',
  'What could €30 unlock?',
]

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : 'Something went wrong.'

/** The devices for `match`, the request and the save, always in the same order. */
export const selectedItems = (w: Wizard) => w.items.filter((i) => i.selected === true)

export const matchesOf = (w: Wizard) => match(selectedItems(w))

const readyIds = (w: Wizard) =>
  matchesOf(w).flatMap(({ id, status }) => (status === 'ready' ? [id] : []))

export const chosenIds = (w: Wizard) => readyIds(w).filter((id) => w.ids.has(id))

/** Names the source devices of a match. */
export function sourcesOf(w: Wizard, { aliases }: Match): string {
  const items = aliasesOf(selectedItems(w))
  return aliases.map((alias) => items.get(alias)?.label ?? alias).join(' + ')
}

/** An approval, a request and an answer hold only for the state that the owner approved. */
export function edited(w: Wizard): void {
  w.revision++
  Object.assign(w.ai, { request: null, approved: false, answer: null, busy: '', problem: '' })
}

/** The kind of role that the device has or can only have, or empty when the owner must choose. */
export function measureOf(item: Item): string {
  const kinds = fittingKinds(item)
  const only = item.kind === 'other' ? '' : (kinds[0] ?? '')
  const kind = item.role ? split(item.role)[0] : only
  return kinds.includes(kind) ? kind : ''
}

/** A role of this kind in this area. Without a room or a name that it needs, only the kind. */
export function roleFor(w: Wizard, item: Item, kind: string, area = item.area): string {
  if (kind === 'grid' || kind === 'plug' || kind === 'flap') return kind
  const others = selectedItems(w).filter((i) => i !== item)
  const plain: Item = { ...item, area, kind: kind as Kind, role: null, selected: true }
  return assignRoles([...others, plain]).at(-1)!.role ?? kind
}

/** The stored devices that Home Assistant no longer has. `prepare` puts them last. */
export function missingItems(w: Wizard): Set<Item> {
  const { items, status } = w.setup
  const lost = status.review.map((id) => items.findLastIndex((i) => i.selected && i.id === id))
  return new Set(w.items.filter((_, i) => lost.includes(i)))
}

/** A stored device that the save would refuse to lose. */
const isStuck = (w: Wizard, item: Item, i: number) =>
  item.selected === true && w.setup.items[i]!.selected === true && !isConfirmed(item)

const isSame = (before: Item, after: Item) =>
  after.selected === true &&
  withoutStream(after.role ?? '') === withoutStream(before.role ?? '') &&
  JSON.stringify(after.profile) === JSON.stringify(before.profile)

export const stuckItems = (w: Wizard) => w.items.filter((item, i) => isStuck(w, item, i))

/** What the save changes for stories and devices of an earlier save. */
export function consequences(w: Wizard): string[] {
  const changed = w.items.filter((item, i) => {
    const before = w.setup.items[i]!
    return before.selected === true && !isStuck(w, item, i) && !isSame(before, item)
  })
  const ready = new Set(readyIds(w))
  const names = changed.map((i) => i.label).join(', ')
  return [
    ...(changed.length
      ? [
          `You removed or changed a saved device: ${names}. Its stories start again tomorrow, and their earlier days stay separate. Was the saved choice wrong? Then delete the story first on the recap page. The new choice then starts at once.`,
        ]
      : []),
    ...w.setup.ids
      .filter((id) => !ready.has(id))
      .map((id) => `${titleOf(id)} has no confirmed device now, so it stops with this save.`),
  ]
}
