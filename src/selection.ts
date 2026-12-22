// The rules of a save. The wizard shows their result before the save, so this file runs in a browser.
import { assignRoles, isConfirmed, needs, split, validRole, withoutStream } from './catalogue.ts'
import type { Item } from './ha.ts'
import type { Profile } from './measure.ts'

/** An item with its confirmed role. */
export type Confirmed = Item & { role: string }

/**
 * The key of the mapping version of a role. Kinds share it only when they share a fact: co2 reads
 * presence, and a plug and a cycle feed the same count.
 */
export function scopeOf(role: string): string {
  const [kind, scope] = split(role)
  return ({ co2: 'presence', plug: 'cycle' }[kind] ?? kind) + scope
}

/** The roles and the facts that a story reads. */
export function needOf(id: string) {
  const [story, scope] = split(id)
  const need = Object.hasOwn(needs, story) ? needs[story] : undefined
  // A summary id with a version is no story id. Without this check, it would match no fact.
  if (!need || /[#@]/.test(id)) throw new Error('Unknown story')
  return { roles: need.roles.map((r) => r + scope), facts: need.facts.map((f) => f + scope) }
}

/** The selected items with a role, reduced to what is stored. */
export function confirm(items: Item[]): Confirmed[] {
  const chosen = items.flatMap((item): Confirmed[] => {
    const { id, registryId, area, label, kind, unit, role, profile } = item
    if (!role || item.selected === false) return []
    if (!validRole.test(role)) throw new Error('A selected item has no supported role')
    const { startWatts, idleWatts }: Partial<Profile> = profile ?? {}
    const known = profile ? { profile: { startWatts, idleWatts } as Profile } : {}
    return [{ id, registryId, area, label, kind, unit, role, ...known }]
  })
  if (new Set(chosen.map((i) => i.role)).size < chosen.length)
    throw new Error('Two selected items share one role')
  // A cycle state beats a plug profile, so the plug is no source of the count.
  const cycles = new Set(chosen.filter((i) => split(i.role)[0] === 'cycle').map((i) => i.role))
  return chosen.filter(
    (i) => split(i.role)[0] !== 'plug' || !cycles.has(`cycle${split(i.role)[1]}`),
  )
}

export const sameEntity = (a: Item, b: Item) =>
  a.registryId && b.registryId ? a.registryId === b.registryId : a.id === b.id

const sameSource = (a: Confirmed, b: Confirmed) =>
  withoutStream(a.role) === withoutStream(b.role) &&
  sameEntity(a, b) &&
  JSON.stringify(a.profile) === JSON.stringify(b.profile)

/** A new source, or none, for a role that the scope already had. */
function remapped(before: Confirmed[], after: Confirmed[]): boolean {
  const roles = new Set(before.map((i) => withoutStream(i.role)))
  return (
    before.some((b) => !after.some((a) => sameSource(a, b))) ||
    after.some((a) => roles.has(withoutStream(a.role)) && !before.some((b) => sameSource(a, b)))
  )
}

/** The scopes whose stories start again with a new mapping version when `after` replaces `before`. */
export function restartedScopes(before: Confirmed[], after: Confirmed[]): Set<string> {
  const inScope = (list: Confirmed[], scope: string) =>
    list.filter((i) => scopeOf(i.role) === scope)
  const scopes = new Set([...before, ...after].map((i) => scopeOf(i.role)))
  return new Set([...scopes].filter((s) => remapped(inScope(before, s), inScope(after, s))))
}

/** What a save of the reviewed items does, when `known` is stored now. */
export function settle(known: Confirmed[], items: Item[]) {
  const assigned = assignRoles(items)
  const confirmed = assigned.filter(isConfirmed)
  const byRole = Map.groupBy(confirmed, (i) => i.role)
  const rivals = [...byRole.values()].filter((group) => group.length > 1)
  const isKept = (a: Item) => known.some((k) => k.role === a.role && sameEntity(k, a))
  // An open choice between two devices blocks only its own stories. The known device stays, because
  // its removal would end its mapping version.
  const settled = confirmed.filter((a) => {
    const group = byRole.get(a.role)!
    return group.length === 1 || group.find(isKept) === a
  })
  return {
    /** The items with their roles, in the same order. */
    assigned,
    kept: confirm(settled),
    /** Selected devices that are stored, but would not be after the save. */
    lost: assigned.filter(
      (a) => a.selected === true && !settled.includes(a) && known.some((k) => sameEntity(k, a)),
    ),
    /** Groups of confirmed devices with one role. A story can read only one of them. */
    rivals,
  }
}
