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

export function parsePath(path: string): Route {
  const parts = path.split('/').filter((p) => p.length > 0)
  if (parts.length === 0) return { name: 'home' }
  // Codes are read aloud and typed on a phone, so lower case is accepted and
  // normalised rather than rejected.
  const [first, second] = [parts[0].toUpperCase(), parts[1] ?? '']
  if (parts.length === 1) {
    if (first === 'TV') return { name: 'unknown', path }
    return validRoomCode(first) ? { name: 'room', code: first } : { name: 'unknown', path }
  }
  if (parts.length === 2 && first === 'TV' && validRoomCode(second.toUpperCase())) {
    return { name: 'tv', code: second.toUpperCase() }
  }
  if (parts.length === 2 && second.toLowerCase() === 'recap' && validRoomCode(first)) {
    return { name: 'recap', code: first }
  }
  return { name: 'unknown', path }
}

export const roomPath = (code: string): string => `/${code.toUpperCase()}`
export const tvPath = (code: string): string => `/tv/${code.toUpperCase()}`
export const recapPath = (code: string): string => `/${code.toUpperCase()}/recap`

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
  if (window.location.pathname !== path) window.history.pushState({}, '', path)
  // A new page should start at the top; pushState alone keeps the old scroll.
  window.scrollTo(0, 0)
  window.dispatchEvent(new PopStateEvent('popstate'))
}
