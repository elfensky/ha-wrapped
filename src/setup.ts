import { assignRoles, isConfirmed, match } from './catalogue.ts'
import type { Inventory, Item } from './ha.ts'
import { entityOf, sameEntity, type Selection, type Store } from './store.ts'

/**
 * A fresh inventory with the stored choices. Only known entities are selected, so the owner must
 * choose each new device and private room. A stored device that is absent now comes last, because
 * its loss would end its mapping version at the next save.
 */
export function prepare(inventory: Inventory, selection: Selection): Item[] {
  const known = new Map(selection.items.map((s) => [entityOf(s, inventory), s]))
  const absent = selection.items.filter((s) => !entityOf(s, inventory))
  const present = inventory.items.map((item) => {
    const stored = known.get(item)
    return {
      ...item,
      selected: stored !== undefined,
      role: stored?.role ?? null,
      profile: stored?.profile,
    }
  })
  return [...present, ...absent.map((s) => ({ ...s, selected: true }))]
}

/**
 * Saves the reviewed stories and their devices. Throws before any write when a story is not ready,
 * or when a selected device that is already stored would be lost.
 */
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
  const lost = assigned.some(
    (a) => a.selected === true && !settled.includes(a) && known.some((k) => sameEntity(k, a)),
  )
  if (lost) throw new Error('A saved device has no clear role, so choose again or deselect it')
  db.saveSelection(settled, ids)
}
