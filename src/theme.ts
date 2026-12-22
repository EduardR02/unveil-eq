export type Theme = 'dark' | 'light'
const key = 'eq.theme'
const colors = { dark: '#0b0d11', light: '#f1f0f6' }

// Dark is the design's default, whatever the system prefers.
export function storedTheme(): Theme {
  try { return localStorage.getItem(key) === 'light' ? 'light' : 'dark' } catch { return 'dark' }
}
export function applyTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme
  document.querySelector<HTMLMetaElement>('meta[name=theme-color]')!.content = colors[theme]
  document.querySelector<HTMLMetaElement>('meta[name=color-scheme]')!.content = theme
}
export function saveTheme(theme: Theme) {
  applyTheme(theme)
  try { localStorage.setItem(key, theme) } catch { /* Keep it for this page only. */ }
}
