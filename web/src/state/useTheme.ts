// Theme selection, shared as a tiny external store so the header toggle and the
// page agree without a provider in every route.
//
// The initial value comes from the inline script in index.html, which picks the
// theme before first paint -- a TV booting into Card Table Felt must not flash a
// cream page at a dim living room.

import { useSyncExternalStore } from 'react'

export type Theme = 'light' | 'felt'

// Keep both of these in step with the inline bootstrap script in web/index.html
// (it carries the same key and the same two colours and cannot import this file);
// the PWA manifest in vite.config.ts repeats the light one as its theme colour.
const KEY = 'scorekeeper:theme'
const THEME_COLORS: Record<Theme, string> = { light: '#FBF8F1', felt: '#132A1E' }

const subscribers = new Set<() => void>()

function read(): Theme {
  if (typeof document === 'undefined') return 'light'
  return document.documentElement.dataset.theme === 'felt' ? 'felt' : 'light'
}

let current: Theme = read()

function apply(theme: Theme): void {
  current = theme
  if (typeof document === 'undefined') return
  document.documentElement.dataset.theme = theme
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', THEME_COLORS[theme])
  try {
    localStorage.setItem(KEY, theme)
  } catch {
    /* a phone that will not remember the preference still gets the theme */
  }
}

function subscribe(onChange: () => void): () => void {
  subscribers.add(onChange)
  return () => subscribers.delete(onChange)
}

export function setTheme(theme: Theme): void {
  apply(theme)
  for (const listener of subscribers) listener()
}

if (typeof window !== 'undefined') {
  // A change made in another tab only reaches us as a storage event. The
  // equality test is what stops the two tabs echoing each other forever, since
  // apply() writes the key straight back.
  window.addEventListener('storage', (event) => {
    if (event.key !== KEY || event.newValue === null || event.newValue === current) return
    setTheme(event.newValue === 'felt' ? 'felt' : 'light')
  })
}

export function useTheme(): { theme: Theme; toggle: () => void; set: (theme: Theme) => void } {
  const theme = useSyncExternalStore(subscribe, () => current, () => 'light' as Theme)
  return {
    theme,
    set: setTheme,
    toggle: () => setTheme(theme === 'felt' ? 'light' : 'felt'),
  }
}
