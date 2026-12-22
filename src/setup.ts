import { match } from './catalogue.ts'
import type { Inventory, Item } from './ha.ts'
import { settle } from './selection.ts'
import { entityOf, type Selection, type Store } from './store.ts'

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
export function saveSelection(
  db: Pick<Store, 'selection' | 'saveSelection'>,
  items: Item[],
  ids: string[],
): void {
  const { assigned, kept, lost } = settle(db.selection().items, items)
  const ready = new Set(match(assigned).flatMap((m) => (m.status === 'ready' ? [m.id] : [])))
  if (!ids.every((id) => ready.has(id))) throw new Error('A chosen story is not ready')
  if (lost.length)
    throw new Error('A saved device has no clear role, so choose again or deselect it')
  db.saveSelection(kept, ids)
}
