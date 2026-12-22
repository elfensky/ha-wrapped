type Value = string | number | boolean | null | undefined | ((event: Event) => void)
export type Child = Node | string | false | null | undefined

function fill<T extends Element>(node: T, props: Record<string, Value>, children: Child[]): T {
  for (const [name, value] of Object.entries(props)) {
    if (typeof value === 'function') node.addEventListener(name, value)
    else if (value === true) node.setAttribute(name, '')
    else if (value !== false && value != null) node.setAttribute(name, String(value))
  }
  node.append(...children.filter((c) => c !== false && c != null))
  return node
}

/**
 * Creates an element. A function becomes a listener, and any other property an attribute. A string
 * child becomes a text node, so text of the home or of a model is never read as markup.
 */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, Value> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  return fill(document.createElement(tag), props, children)
}

/** Creates a part of a drawing, in the same way. */
export const svg = <K extends keyof SVGElementTagNameMap>(
  tag: K,
  props: Record<string, Value> = {},
  ...children: Child[]
): SVGElementTagNameMap[K] =>
  fill(document.createElementNS('http://www.w3.org/2000/svg', tag), props, children)

export const button = (
  label: string,
  click: (event: Event) => void,
  props: Record<string, Value> = {},
) => el('button', { type: 'button', click, ...props }, label)

/**
 * Replaces the content. The control with the same id keeps the focus, or else the first heading
 * or note that can have it.
 */
export function swap(parent: HTMLElement, ...children: Child[]): void {
  const active = parent.contains(document.activeElement) ? document.activeElement : null
  const place = active?.getBoundingClientRect()
  parent.replaceChildren(...children.filter((c) => c !== false && c != null))
  if (!active || !place) return
  // The focus must not take the page back to a control that the owner scrolled away from.
  const preventScroll = place.bottom < 0 || place.top > innerHeight
  // An id can hold the name of a room, so it is no safe part of a selector.
  const all = [...parent.querySelectorAll<HTMLElement>('[id]')]
  if (active.id) all.find((node) => node.id === active.id)?.focus({ preventScroll })
  if (parent.contains(document.activeElement)) return
  const near = parent.querySelector<HTMLElement>('h2[tabindex]')
  ;(near ?? parent.querySelector<HTMLElement>('[tabindex]'))?.focus({ preventScroll })
}
