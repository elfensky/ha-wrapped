import type { Match } from '../src/catalogue.ts'
import type { RequestPreview } from '../src/discovery.ts'
import type { Item } from '../src/ha.ts'
import type { Status } from '../src/store.ts'
import type { Summary } from '../src/stories.ts'
import type { Period } from '../src/time.ts'

export type Setup = {
  /** The name of the Home Assistant installation. */
  name: string
  zone: string
  demo: boolean
  /** Without access to the registry, the owner names the rooms. */
  mode: 'registry' | 'manual'
  /** As setup.prepare returns them. */
  items: Item[]
  /** The stored story ids. */
  ids: string[]
  providers: { id: string; label: string }[]
  status: Status
}

export type Recap = {
  energy?: { solar: boolean }
  period: Period
  /** Inclusive local dates. `to` is null before the first completed day. */
  from: string
  to: string | null
  today: string
  zone: string
  /** Anchors for `recap`, null when there is none. */
  previous: string | null
  next: string | null
  status: Status
  /** A fictional home, without owner controls. */
  demo: boolean
  ids: string[]
  /** As Store.removed returns them. Their stored days can all be in another period. */
  removed: string[]
  /** The stories of `ids` and `removed`. Never another one that the same facts could tell. */
  stories: Summary[]
}

/** Each method rejects with an Error whose message the owner can read. */
export type Api = {
  inventory: () => Promise<Setup>
  /** Sends nothing to a provider. */
  previewRequest: (items: Item[], question: string, provider: string) => Promise<RequestPreview>
  /** Sends exactly this request, so call it only after the approval of the owner. */
  suggest: (approved: RequestPreview) => Promise<Match[]>
  saveSelection: (items: Item[], ids: string[]) => Promise<void>
  /** An empty anchor is today in the zone of Home Assistant. */
  recap: (period: Period, anchor: string) => Promise<Recap>
  pause: (paused: boolean) => Promise<void>
  /** Deletes all of them, or none. */
  deleteStories: (ids: string[]) => Promise<void>
  reset: () => Promise<void>
}

const FAILED = 'The service did not answer as expected. Try again.'
// Longer than the slowest answer of Home Assistant that the service waits for.
const PATIENCE = 90_000

export async function call<T>(path: string, body?: unknown): Promise<T> {
  const post = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }
  const response = await fetch(path, {
    ...(body === undefined ? {} : post),
    cache: 'no-store',
    signal: AbortSignal.timeout(PATIENCE),
  }).catch(() => null)
  const reply: unknown = await response?.json().catch(() => undefined)
  if (response?.ok && reply !== undefined) return reply as T
  const { error } = (reply ?? {}) as { error?: unknown }
  throw new Error(typeof error === 'string' && error ? error : FAILED)
}

// Relative addresses also work below the path prefix of an ingress.
export const api: Api = {
  inventory: () => call('api/inventory'),
  previewRequest: (items, question, provider) => call('api/preview', { items, question, provider }),
  suggest: (approved) => call('api/suggest', approved),
  saveSelection: (items, ids) => call('api/selection', { items, ids }),
  recap: (period, anchor) => call(`api/recap?${new URLSearchParams({ period, anchor })}`),
  pause: (paused) => call('api/pause', { paused }),
  deleteStories: (ids) => call('api/delete', { ids }),
  reset: () => call('api/reset', { confirm: 'reset' }),
}
