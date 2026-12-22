type Value = string | number | boolean | null | undefined | ((event: Event) => void)
export type Child = Node | string | false | null | undefined

/**
 * Creates an element. A function becomes a listener, and any other property an attribute. A string
 * child becomes a text node, so text of the home or of a model is never read as markup.
 */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, Value> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  for (const [name, value] of Object.entries(props)) {
    if (typeof value === 'function') node.addEventListener(name, value)
    else if (value === true) node.setAttribute(name, '')
    else if (value !== false && value != null) node.setAttribute(name, String(value))
  }
  node.append(...children.filter((c) => c !== false && c != null))
  return node
}

export const button = (label: string, click: () => void, props: Record<string, Value> = {}) =>
  el('button', { type: 'button', click, ...props }, label)

/**
 * Replaces the content. The control with the same id keeps the focus, or else the first heading
 * or note that can have it. An input with the same id keeps text that the owner did not submit.
 */
export function swap(parent: HTMLElement, ...children: Child[]): void {
  const active = parent.contains(document.activeElement) ? document.activeElement : null
  const drafts = [...parent.querySelectorAll('input')].filter(
    (i) => i.id && i.type !== 'checkbox' && i.value !== i.defaultValue,
  )
  parent.replaceChildren(...children.filter((c) => c !== false && c != null))
  const inputs = [...parent.querySelectorAll('input')]
  for (const { id, value } of drafts) {
    const input = inputs.find((i) => i.id === id)
    if (input) input.value = value
  }
  if (!active) return
  // An id can hold the name of a room, so it is no safe part of a selector.
  const all = [...parent.querySelectorAll<HTMLElement>('[id]')]
  if (active.id) all.find((node) => node.id === active.id)?.focus()
  if (parent.contains(document.activeElement)) return
  const near = parent.querySelector<HTMLElement>('h2[tabindex]')
  ;(near ?? parent.querySelector<HTMLElement>('[tabindex]'))?.focus()
}
