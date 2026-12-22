import {
  aliasesOf,
  assignRoles,
  fittingKinds,
  isConfirmed,
  match,
  split,
  type Match,
} from '../src/catalogue.ts'
import type { RequestPreview } from '../src/discovery.ts'
import type { Item, Kind } from '../src/ha.ts'
import {
  needOf,
  restartedScopes,
  sameEntity,
  scopeOf,
  settle,
  type Confirmed,
} from '../src/selection.ts'
import type { Api, Setup } from './api.ts'

export type Ai = {
  on: boolean
  provider: string
  prompt: string
  /** The own text of the owner. It replaces the prompt. */
  custom: string
  request: RequestPreview | null
  approved: boolean
  /** The request left the page. The service takes it only once, so the next one needs a review. */
  sent: boolean
  answer: Match[] | null
  /** What the owner waits for, or empty. */
  busy: string
  /** When the page sent the request, on the clock of `performance`. */
  since: number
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
  /** Confirmed devices whose answer the owner wants to change, with the role to return to. */
  open: Map<Item, Item['role']>
  /** Typed or chosen values that the owner did not submit, by device and field. */
  drafts: Map<Item, Map<string, string>>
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

/** The label, with the entity id when another device has the same label. */
export const nameOf = (w: Wizard, item: Item) =>
  w.items.some((i) => i !== item && i.label === item.label)
    ? `${item.label} (${item.id})`
    : item.label

/** Names the source devices of a match. */
export function sourcesOf(w: Wizard, { aliases }: Match): string {
  const items = aliasesOf(selectedItems(w))
  return aliases.map((alias) => nameOf(w, items.get(alias)!)).join(' + ')
}

/** An approval, a request and an answer hold only for the state that the owner approved. */
export function edited(w: Wizard): void {
  w.revision++
  Object.assign(w.ai, {
    request: null,
    approved: false,
    sent: false,
    answer: null,
    busy: '',
    problem: '',
  })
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
  // A deselected device keeps its name, so that its chosen story cannot move to another device.
  const others = w.items
    .filter((i) => i !== item && (i.selected || i.role))
    .map((i) => ({ ...i, selected: true }))
  const plain: Item = { ...item, area, kind: kind as Kind, role: null, selected: true }
  return assignRoles([...others, plain]).at(-1)!.role ?? kind
}

/** The stored devices that Home Assistant no longer has. `prepare` puts them last. */
export function missingItems(w: Wizard): Set<Item> {
  const { items, status } = w.setup
  const lost = status.review.map((id) => items.findLastIndex((i) => i.selected && i.id === id))
  return new Set(w.items.filter((_, i) => lost.includes(i)))
}

const known = (w: Wizard) =>
  w.setup.items.filter((i): i is Confirmed => i.selected === true && !!i.role)

/** What the owner still has to answer about the selected devices. */
export function answersOf(w: Wizard) {
  const items = selectedItems(w)
  const { assigned, kept, lost, rivals } = settle(known(w), items)
  const roles = new Map(items.map((item, i) => [item, assigned[i]!]))
  const own = rivals.map((group) => items.filter((_, i) => group.includes(assigned[i]!)))
  const open = items.filter((i) => !isConfirmed(roles.get(i)!) || own.some((g) => g.includes(i)))
  return { roles, kept, lost, rivals: own, open }
}

/** What a save would do now, by the rules of the service. */
export function outcomeOf(w: Wizard) {
  const { kept, lost, rivals, open } = answersOf(w)
  const stored = known(w)
  const chosen = chosenIds(w)
  // A chosen story that waits for an answer must not stop without a decision of the owner.
  const waiting = matchesOf(w).filter((m) => m.status === 'confirm' && w.ids.has(m.id))
  const restarted = restartedScopes(stored, kept)
  const restarts = (id: string) => needOf(id).roles.some((role) => restarted.has(scopeOf(role)))
  const stopped = w.setup.ids.filter((id) => !chosen.includes(id))
  return {
    chosen,
    open,
    blocked:
      lost.length > 0 ||
      waiting.length > 0 ||
      rivals.flat().some((i) => stored.some((k) => sameEntity(k, i))),
    /** Without a choice now or before, a save has no purpose. */
    empty: !chosen.length && !w.setup.ids.length && !stored.length,
    restarted: chosen.filter(restarts),
    stopped: stopped.map((id) => ({ id, restarts: restarts(id) })),
  }
}
