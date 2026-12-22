import { assignRoles, isConfirmed, match } from './catalogue.ts'
import type { Item } from './ha.ts'
import { entityOf, sameEntity, type Selection, type Store } from './store.ts'

/**
 * A fresh inventory with the stored choices. Only known entities are selected, so the owner must
 * choose each new device and private room.
 */
export function prepare(items: Item[], selection: Selection): Item[] {
  const mode = items.some((i) => i.registryId) ? 'registry' : 'manual'
  const known = new Map(selection.items.map((s) => [entityOf(s, { mode, items }), s]))
  return items.map((item) => {
    const stored = known.get(item)
    return {
      ...item,
      selected: stored !== undefined,
      role: stored?.role ?? null,
      profile: stored?.profile,
    }
  })
}

/** Saves the reviewed stories and their devices. Throws before any write when one is not ready. */
export function saveSelection(db: Store, items: Item[], ids: string[]): void {
  const assigned = assignRoles(items)
  const ready = new Set(match(assigned).flatMap((m) => (m.status === 'ready' ? [m.id] : [])))
  if (!ids.every((id) => ready.has(id))) throw new Error('A chosen story is not ready')
  const confirmed = assigned.filter(isConfirmed)
  const known = db.selection().items
  // An open choice between two devices blocks only its own stories. The known device stays, because
  // its removal would end its mapping version.
  const settled = confirmed.filter(
    (a) =>
      confirmed.every((b) => a === b || a.role !== b.role) ||
      known.some((k) => k.role === a.role && sameEntity(k, a)),
  )
  db.saveSelection(settled, ids)
}
