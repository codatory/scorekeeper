import { describe, expect, it } from 'vitest'
import { parsePath, recapPath, roomPath, tvPath } from '../router'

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
})

describe('paths', () => {
  it('normalises the code on the way out', () => {
    expect(roomPath('k7m9')).toBe('/K7M9')
    expect(tvPath('k7m9')).toBe('/tv/K7M9')
    expect(recapPath('k7m9')).toBe('/K7M9/recap')
  })
})
