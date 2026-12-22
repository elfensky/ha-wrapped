import { el } from './dom.ts'

const KEY = 'ha-wrapped-theme'
const themes = { system: 'System', light: 'Light', dark: 'Dark' }
type Theme = keyof typeof themes

function apply(theme: Theme): void {
  const { dataset } = document.documentElement
  if (theme === 'system') delete dataset.theme
  else dataset.theme = theme
}

/** Applies the theme that the owner chose, also on an earlier visit. */
export function openTheme(): void {
  let theme = document.documentElement.dataset.theme
  try {
    theme = localStorage.getItem(KEY) ?? theme
  } catch {
    // A browser can refuse the storage. The choice then lasts as long as the page.
  }
  apply(theme === 'light' || theme === 'dark' ? theme : 'system')
}

function chooseTheme(theme: Theme): void {
  apply(theme)
  try {
    localStorage.setItem(KEY, theme)
  } catch {
    // As above.
  }
}

/** The top row of a page: its own part, and the choice of the theme. */
export function topRow(own: HTMLElement | false | undefined): HTMLElement {
  const current = document.documentElement.dataset.theme ?? 'system'
  const change = () => chooseTheme(select.value as Theme)
  const select = el(
    'select',
    { id: 'theme', change },
    ...Object.entries(themes).map(([value, name]) =>
      el('option', { value, selected: value === current }, name),
    ),
  )
  return el('div', { class: 'row settings' }, el('span', {}, own), el('label', {}, 'Theme', select))
}
