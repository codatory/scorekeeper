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
  if (typeof document !== 'undefined' && document.documentElement.dataset.theme) {
    return document.documentElement.dataset.theme === 'felt' ? 'felt' : 'light'
  }
  // No bootstrap script ran (a unit test importing this module directly, a
  // non-HTML host): the persisted preference is the truth, not the 'light'
  // default -- otherwise a felt user flashes light and has to toggle twice.
  try {
    return localStorage.getItem(KEY) === 'felt' ? 'felt' : 'light'
  } catch {
    return 'light'
  }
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
  // Braces, not an expression body: the cleanup's type is () => void, which is
  // what useSyncExternalStore asks for -- returning Set#delete's boolean is a
  // typing trap even though TypeScript happens to allow it.
  return () => {
    subscribers.delete(onChange)
  }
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
    // A synthetic event, or one from another storage area, is not this
    // preference: only a real localStorage event for our key counts.
    if (event.storageArea && event.storageArea !== localStorage) return
    if (event.key !== KEY || event.newValue === null || event.newValue === current) return
    setTheme(event.newValue === 'felt' ? 'felt' : 'light')
  })
}

export function useTheme(): { theme: Theme; toggle: () => void; set: (theme: Theme) => void } {
  const theme = useSyncExternalStore(subscribe, () => current, () => 'light' as Theme)
  return {
    theme,
    set: setTheme,
    // Computed from the store's current value, not the render-scoped one: two
    // toggles in the same tick (a double-click) would otherwise both compute
    // from the stale value and the second would silently overwrite the first.
    toggle: () => setTheme(current === 'felt' ? 'light' : 'felt'),
  }
}
