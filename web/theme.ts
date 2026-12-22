const KEY = 'ha-wrapped-theme'
export const themes = { system: 'System', light: 'Light', dark: 'Dark' }
export type Theme = keyof typeof themes

function apply(theme: Theme): Theme {
  const { dataset } = document.documentElement
  if (theme === 'system') delete dataset.theme
  else dataset.theme = theme
  return theme
}

/** Applies the theme that the owner chose, also on an earlier visit. */
export function openTheme(): Theme {
  let theme = document.documentElement.dataset.theme
  try {
    theme = localStorage.getItem(KEY) ?? theme
  } catch {
    // A browser can refuse the storage. The choice then lasts as long as the page.
  }
  return apply(theme === 'light' || theme === 'dark' ? theme : 'system')
}

export function chooseTheme(theme: Theme): void {
  apply(theme)
  try {
    localStorage.setItem(KEY, theme)
  } catch {
    // As above.
  }
}
