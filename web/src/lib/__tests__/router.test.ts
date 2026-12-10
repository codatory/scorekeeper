import { afterEach, describe, expect, it, vi } from 'vitest'
import { navigate, parsePath, recapPath, roomPath, tvPath } from '../router'

describe('parsePath', () => {
  it('treats the root as home', () => {
    expect(parsePath('/')).toEqual({ name: 'home' })
    expect(parsePath('')).toEqual({ name: 'home' })
  })

  it('reads a room code in any case', () => {
    expect(parsePath('/k7m9')).toEqual({ name: 'room', code: 'K7M9' })
    expect(parsePath('/K7M9/')).toEqual({ name: 'room', code: 'K7M9' })
  })

  it('separates the television route from a room whose code is TV', () => {
    expect(parsePath('/tv/K7M9')).toEqual({ name: 'tv', code: 'K7M9' })
    expect(parsePath('/tv/')).toEqual({ name: 'unknown', path: '/tv/' })
    expect(parsePath('/tv')).toEqual({ name: 'unknown', path: '/tv' })
  })

  it('finds the recap route', () => {
    expect(parsePath('/K7M9/recap')).toEqual({ name: 'recap', code: 'K7M9' })
  })

  it('rejects codes the Crockford alphabet excludes', () => {
    // I, L, O and U are absent on purpose: they are misread aloud.
    for (const path of ['/ILOU', '/TOO', '/AB1']) {
      expect(parsePath(path).name).toBe('unknown')
    }
  })

  it('does not invent routes', () => {
    expect(parsePath('/tv/K7M9/deep')).toEqual({ name: 'unknown', path: '/tv/K7M9/deep' })
    expect(parsePath('/K7M9/roster')).toEqual({ name: 'unknown', path: '/K7M9/roster' })
  })

  it('routes a URL that carries a query or fragment', () => {
    // A hand-edited or shared URL like /K7M9?join=1 must still reach the
    // room: the query is not part of the route.
    expect(parsePath('/K7M9?join=1')).toEqual({ name: 'room', code: 'K7M9' })
    expect(parsePath('/tv/K7M9#top')).toEqual({ name: 'tv', code: 'K7M9' })
    expect(parsePath('/K7M9/recap?x=1')).toEqual({ name: 'recap', code: 'K7M9' })
  })
})

describe('paths', () => {
  it('normalises the code on the way out', () => {
    expect(roomPath('k7m9')).toBe('/K7M9')
    expect(tvPath('k7m9')).toBe('/tv/K7M9')
    expect(recapPath('k7m9')).toBe('/K7M9/recap')
  })
})

describe('navigate', () => {
  const seen: { pushed: string[]; events: string[] } = { pushed: [], events: [] }

  afterEach(() => vi.unstubAllGlobals())

  /** The least window that can report what navigate did to the history. */
  function at(pathname: string): void {
    seen.pushed = []
    seen.events = []
    vi.stubGlobal('window', {
      location: { pathname },
      history: { pushState: (_state: unknown, _title: string, url: string) => seen.pushed.push(url) },
      scrollTo: () => undefined,
      dispatchEvent: (event: { type: string }) => seen.events.push(event.type),
    })
    vi.stubGlobal('PopStateEvent', class {
      constructor(public type: string) {}
    })
  }

  it('pushes a same-origin path and tells the subscribers', () => {
    at('/')
    navigate('/K7M9')
    expect(seen.pushed).toEqual(['/K7M9'])
    expect(seen.events).toEqual(['popstate'])
  })

  it('does nothing when the path has not moved', () => {
    at('/K7M9')
    navigate('/K7M9')
    expect(seen.pushed).toEqual([])
    expect(seen.events).toEqual([])
  })

  it('refuses a path that would leave this origin', () => {
    at('/')
    for (const hostile of ['//evil.example/x', 'https://evil.example/K7M9', 'javascript:alert(1)']) {
      expect(() => navigate(hostile)).not.toThrow()
    }
    expect(seen.pushed).toEqual([])
    expect(seen.events).toEqual([])
  })
})
