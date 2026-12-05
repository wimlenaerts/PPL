export type Theme = 'licht' | 'donker' | 'systeem'
const KEY = 'ppl-thema'

export function getTheme(): Theme {
  const t = localStorage.getItem(KEY)
  return t === 'licht' || t === 'donker' ? t : 'systeem'
}

export function applyTheme(t: Theme = getTheme()) {
  const dark = t === 'donker' || (t === 'systeem' && window.matchMedia('(prefers-color-scheme: dark)').matches)
  document.documentElement.classList.toggle('dark', dark)
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light'
}

export function setTheme(t: Theme) {
  localStorage.setItem(KEY, t)
  applyTheme(t)
}
