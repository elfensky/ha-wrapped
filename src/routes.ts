import { isDeepStrictEqual } from 'node:util'
import type { Recap, Setup } from '../web/api.ts'
import { baseOf, withoutStream } from './catalogue.ts'
import { previewRequest, suggest, type RequestPreview } from './discovery.ts'
import type { Inventory, Item, Source } from './ha.ts'
import { isRecord } from './history.ts'
import type { Profile } from './measure.ts'
import { YEARS } from './reconcile.ts'
import { needOf, scopeOf } from './selection.ts'
import { prepare, saveSelection } from './setup.ts'
import type { Selection, Store } from './store.ts'
import { summarize } from './stories.ts'
import { comparisonFor, localDate, shiftAnchor, windowFor, type Period } from './time.ts'

type Seen = { info: Source['info']; inventory: Inventory }

/** What the owner sees and does. The demo has its own, without Home Assistant or storage. */
export type Home = {
  energy?: import('./energy-service.ts').Reports
  demo: boolean
  store: Pick<
    Store,
    | 'read'
    | 'zone'
    | 'setZone'
    | 'status'
    | 'selection'
    | 'saveSelection'
    | 'matchInventory'
    | 'removed'
    | 'newestVersions'
    | 'pause'
    | 'resume'
    | 'deleteStories'
    | 'reset'
  >
  look: () => Promise<Seen>
}

export type Route =
  | { method: 'GET'; answer: (query: URLSearchParams) => unknown }
  | { method: 'POST'; answer: (body: Record<string, unknown>) => unknown }

/** A reply with a text for the owner. Any other error can hold a secret, and gets no text. */
export class Refusal extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

const periods: Period[] = ['week', 'month', 'quarter', 'year', 'decade']
/** Longer than a name in Home Assistant should be. */
const MAX_TEXT = 1000

const invalid = (what: string) => new Refusal(400, `The request has no valid ${what}`)

/** Runs a check without side effects, whose errors are texts for the owner. */
function checked<T>(check: () => T): T {
  try {
    return check()
  } catch (error) {
    throw new Refusal(400, (error as Error).message)
  }
}

function textOf(value: unknown, what: string): string {
  if (typeof value !== 'string' || value.length > MAX_TEXT) throw invalid(what)
  return value
}

function listOf(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value)) throw invalid(what)
  return value
}

function profileOf(value: unknown): Profile | undefined {
  if (value === undefined || value === null) return undefined
  const { startWatts, idleWatts } = isRecord(value) ? value : {}
  if (typeof startWatts !== 'number' || typeof idleWatts !== 'number')
    throw invalid('power profile')
  return { startWatts, idleWatts }
}

/**
 * The device that the page means, with the choices of the owner. Its facts come from `own`, because
 * the page could claim any kind, unit or registry id. The registry id only tells apart a stored
 * device and a new one under its old name.
 */
function itemOf(value: unknown, own: Item[]): Item {
  if (!isRecord(value)) throw invalid('device')
  const { id, registryId = null, selected, role, profile, label, area } = value
  const found = own.find((i) => i.id === id && i.registryId === registryId)
  if (!found) throw new Refusal(400, 'A device is not known here. Open the setup again.')
  if (typeof selected !== 'boolean') throw invalid('device')
  return {
    ...found,
    selected,
    role: role === undefined || role === null ? null : textOf(role, 'role'),
    profile: profileOf(profile),
    label: textOf(label, 'label'),
    area: area === undefined || area === null ? null : textOf(area, 'area'),
  }
}

/** The mapping version of the last setup of each story, and the devices of it. */
function setupsOf(
  { items, versions, ids }: Selection,
  removed: string[],
  newest: Map<string, number>,
) {
  const setups = [...ids, ...removed].map((id) => {
    const { roles, facts } = needOf(id)
    const own = versions[scopeOf(roles[0]!)]?.version
    // The version of a removed story can be a later one, without any day.
    const last = ids.includes(id) ? own : Math.max(...facts.map((f) => newest.get(f) ?? 0))
    const used = items.filter((i) => roles.includes(withoutStream(i.role)))
    return { id, last, source: last === own ? used.map((i) => i.label).join(', ') : '' }
  })
  return {
    versions: Object.fromEntries(setups.map(({ id, last }) => [id, last])),
    sources: Object.fromEntries(setups.map(({ id, source }) => [id, source])),
  }
}

function isDate(text: string): boolean {
  // Temporal also accepts a time, and another calendar with other months.
  if (!/^\d{4}-\d\d-\d\d$/.test(text)) return false
  try {
    return !!Temporal.PlainDate.from(text)
  } catch {
    return false
  }
}

const later = (a: string, b: string) => (a > b ? a : b)
const earlier = (a: string, b: string) => (a < b ? a : b)

function recapOf({ demo, store, energy }: Home, query: URLSearchParams): Recap {
  const period = periods.find((p) => p === query.get('period'))
  if (!period) throw invalid('period')
  // Without a zone nothing is stored yet, so the page shows only the way to the setup.
  const zone = store.zone() ?? 'UTC'
  const local = localDate(Date.now(), zone)
  const today = local.toString()
  const oldest = local.subtract({ years: YEARS }).toString()
  const anchor = query.get('anchor') || today
  if (!isDate(anchor) || anchor < oldest || anchor > today)
    throw new Refusal(400, `Choose a date in the last ${YEARS} years`)

  const window = windowFor(anchor, period, zone, today)
  const from = localDate(window.start, zone).toString()
  const before = comparisonFor(window)
  const facts = store.read(window)
  const status = store.status()
  const selection = store.selection()
  const removed = store.removed()
  const shown = [...selection.ids, ...removed]
  const first = status.earliest && later(status.earliest, oldest)
  const stories = summarize(facts, period, window, {
    previous: before ? store.read(before) : undefined,
    ...setupsOf(selection, removed, store.newestVersions()),
    lastImport: status.lastImport ?? undefined,
  })
  return {
    period,
    from,
    to: window.end > window.start ? localDate(window.end - 1, zone).toString() : null,
    today,
    zone,
    energy: energy && { solar: !!energy.solar },
    // The same day of the period before can lie outside of the ten years, or before the first day.
    previous: first && first < from ? later(shiftAnchor(anchor, period, -1), first) : null,
    next:
      windowFor(today, period, zone, today).start === window.start
        ? null
        : earlier(shiftAnchor(anchor, period, 1), today),
    status,
    demo,
    ids: selection.ids,
    removed,
    stories: stories
      .filter((s) => shown.includes(baseOf(s.id)))
      // An earlier version can come from other devices than the present ones.
      .map((s) => (s.id === baseOf(s.id) ? s : { ...s, source: '' })),
  }
}

const providersIn = ({ items }: Inventory): Setup['providers'] =>
  items.flatMap(({ id, label }) => (id.startsWith('ai_task.') ? [{ id, label }] : []))

/** After `matchInventory`, so that the items and the status agree. */
function setupOf({ demo, store }: Home, { info, inventory }: Seen): Setup {
  const selection = store.selection()
  return {
    ...info,
    demo,
    mode: inventory.mode,
    items: prepare(inventory, selection),
    ids: selection.ids,
    providers: providersIn(inventory),
    status: store.status(),
  }
}

function pause({ store }: Home, { paused }: Record<string, unknown>): null {
  if (typeof paused !== 'boolean') throw invalid('pause')
  if (paused) store.pause()
  else store.resume()
  return null
}

const idsOf = (value: unknown) => listOf(value, 'list of stories').map((id) => textOf(id, 'story'))

const outdated = () => new Refusal(409, 'The setup changed in the meantime. Try again.')

/** Reads the home once for all requests that wait at the same time, and stores what it finds. */
function reader({ look, store }: Home, found: () => void) {
  let known: Seen | null = null
  let looking: Promise<Seen> | null = null
  let resets = 0

  const read = (): Promise<Seen> => {
    if (looking) return looking
    const before = resets
    const own: Promise<Seen> = look()
      .then((seen) => {
        // A reset leaves nothing behind, so also not what an older read found.
        if (resets !== before) throw outdated()
        store.setZone(seen.info.zone)
        store.matchInventory(seen.inventory)
        known = seen
        found()
        return seen
      })
      .finally(() => {
        if (looking === own) looking = null
      })
    looking = own
    return own
  }
  return {
    read,
    /** The last result, or a first one. */
    last: async () => known ?? (await read()),
    forget: () => {
      resets++
      known = null
      looking = null
    },
  }
}

/** The routes of one home by path. They keep the last inventory and the one pending AI request. */
export function routesOf(home: Home): Map<string, Route> {
  const { store } = home
  let pending: RequestPreview | null = null
  let changes = 0

  // A request for the devices of before is no longer what the owner would send.
  const { read, last, forget } = reader(home, () => {
    pending = null
  })
  /** Before each change, so that nothing from before it can undo it or be sent. */
  const outdate = () => {
    pending = null
    changes++
  }
  const unchanged = async <T>(wait: Promise<T>): Promise<T> => {
    const before = changes
    const result = await wait
    if (changes !== before) throw outdated()
    return result
  }

  const itemsOf = async (value: unknown): Promise<Item[]> => {
    const list = listOf(value, 'list of devices')
    if (!list.length) return []
    const { inventory } = await last()
    const own = prepare(inventory, store.selection())
    const items = list.map((item) => itemOf(item, own))
    const keys = items.map((i) => JSON.stringify([i.id, i.registryId]))
    if (new Set(keys).size < items.length) throw invalid('list of devices')
    return items
  }

  const preview = async (body: Record<string, unknown>) => {
    const items = await unchanged(itemsOf(body.items))
    const question = textOf(body.question, 'question')
    const { inventory } = await unchanged(last())
    const provider = providersIn(inventory).find((p) => p.id === body.provider)
    if (!provider) throw new Refusal(400, 'Choose an AI Task of Home Assistant')
    pending = checked(() => previewRequest(items, question, provider.id))
    return pending
  }

  const approve = (body: Record<string, unknown>) => {
    const kept = pending
    if (!kept || !isDeepStrictEqual(body, kept))
      throw new Refusal(409, 'This request is not valid any more. Review the request again.')
    // Before the send, so that one approval is one request.
    pending = null
    return suggest(kept, body as RequestPreview)
  }

  const select = async (body: Record<string, unknown>) => {
    const ids = idsOf(body.ids)
    const items = await unchanged(itemsOf(body.items))
    // The rules run without the store first, so that no error of the store reaches the page.
    let settled: [Item[], string[]] = [[], []]
    const selection = store.selection()
    const keep = (...kept: typeof settled) => void (settled = kept)
    checked(() => saveSelection({ selection: () => selection, saveSelection: keep }, items, ids))
    outdate()
    store.saveSelection(...settled)
    return null
  }

  const remove = (body: Record<string, unknown>) => {
    const ids = idsOf(body.ids)
    if (!ids.length) throw invalid('list of stories')
    checked(() => ids.forEach(needOf))
    outdate()
    store.deleteStories(ids)
    return null
  }

  const reset = ({ confirm }: Record<string, unknown>) => {
    if (confirm !== 'reset') throw new Refusal(400, 'Confirm that you want to delete everything')
    // The next save must read the time zone again.
    forget()
    outdate()
    store.reset()
    return null
  }

  const routes = new Map<string, Route>([
    ['/api/inventory', { method: 'GET', answer: async () => setupOf(home, await read()) }],
    ['/api/recap', { method: 'GET', answer: (query) => recapOf(home, query) }],
    ['/api/preview', { method: 'POST', answer: preview }],
    ['/api/suggest', { method: 'POST', answer: approve }],
    ['/api/selection', { method: 'POST', answer: select }],
    ['/api/pause', { method: 'POST', answer: (body) => pause(home, body) }],
    ['/api/delete', { method: 'POST', answer: remove }],
    ['/api/reset', { method: 'POST', answer: reset }],
  ])
  if (home.energy) routes.set('/api/costs', { method: 'GET', answer: home.energy.costs })
  if (home.energy?.solar) routes.set('/api/solar', { method: 'POST', answer: home.energy.solar })
  return routes
}
