// Path routing without a router dependency.
//
// Four routes is not a library's worth of problem, and a hash-free path is what
// lets the Go server's SPA fallback serve /tv/K7M9 on a hard refresh.

import { useSyncExternalStore } from 'react'
import { validRoomCode } from '../domain/types'

export type Route =
  | { name: 'home' }
  | { name: 'room'; code: string }
  | { name: 'tv'; code: string }
  | { name: 'recap'; code: string }
  | { name: 'unknown'; path: string }

// The two literal segments the URL shape is built from, so parsePath and the
// path builders below cannot drift apart.
const TV_SEGMENT = 'tv'
const RECAP_SEGMENT = 'recap'

export function parsePath(path: string): Route {
  // A query or fragment is not part of the route: a hand-edited or shared URL
  // like /K7M9?join=1 must still reach the room, not fall through to unknown.
  const route = path.split(/[?#]/, 1)[0]
  const parts = route.split('/').filter((p) => p.length > 0)
  if (parts.length === 0) return { name: 'home' }
  // Codes are read aloud and typed on a phone, so lower case is accepted and
  // normalised rather than rejected.
  const head = parts[0].toLowerCase()
  const [first, second] = [parts[0].toUpperCase(), parts[1] ?? '']
  if (parts.length === 1) {
    if (head === TV_SEGMENT) return { name: 'unknown', path: route }
    return validRoomCode(first) ? { name: 'room', code: first } : { name: 'unknown', path: route }
  }
  if (parts.length === 2 && head === TV_SEGMENT && validRoomCode(second.toUpperCase())) {
    return { name: 'tv', code: second.toUpperCase() }
  }
  if (parts.length === 2 && second.toLowerCase() === RECAP_SEGMENT && validRoomCode(first)) {
    return { name: 'recap', code: first }
  }
  return { name: 'unknown', path: route }
}

export const roomPath = (code: string): string => `/${code.toUpperCase()}`
export const tvPath = (code: string): string => `/${TV_SEGMENT}/${code.toUpperCase()}`
export const recapPath = (code: string): string => `/${code.toUpperCase()}/${RECAP_SEGMENT}`

const subscribe = (onChange: () => void): (() => void) => {
  if (typeof window === 'undefined') return () => undefined
  window.addEventListener('popstate', onChange)
  return () => window.removeEventListener('popstate', onChange)
}

const snapshot = (): string => (typeof window === 'undefined' ? '/' : window.location.pathname)

export function useRoute(): Route {
  return parsePath(useSyncExternalStore(subscribe, snapshot, () => '/'))
}

export function navigate(path: string): void {
  if (typeof window === 'undefined') return
  // Only same-origin absolute paths may reach history: a protocol-relative or
  // schemed value would make pushState throw a cross-origin SecurityError.
  // Browsers normalise a backslash to a slash in special-scheme URLs, so '/\x'
  // resolves to a different origin just as '//x' does.
  if (!path.startsWith('/') || /^[/\\]/.test(path.slice(1))) return
  if (window.location.pathname === path) return
  window.history.pushState({}, '', path)
  // A new page should start at the top; pushState alone keeps the old scroll.
  window.scrollTo(0, 0)
  window.dispatchEvent(new PopStateEvent('popstate'))
}
