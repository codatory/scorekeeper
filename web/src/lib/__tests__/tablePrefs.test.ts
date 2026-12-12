// The table phone's own preferences: large targets, haptics, the clock buzzer.
// Per device, opt-in where a surprise would be unwelcome, and respectful of the
// device's reduced-motion setting.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  hapticsEnabled,
  largeTargetsEnabled,
  setHapticsEnabled,
  setLargeTargetsEnabled,
  setSoundEnabled,
  soundEnabled,
} from '../device'
import { hapticConfirm, hapticTick } from '../haptics'

function memoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() {
      return map.size
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => [...map.keys()][index] ?? null,
    removeItem: (key: string) => void map.delete(key),
    setItem: (key: string, value: string) => void map.set(key, String(value)),
  } as Storage
}

function stub(name: string, value: unknown): void {
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
}

let vibrate: ReturnType<typeof vi.fn>

beforeEach(() => {
  stub('localStorage', memoryStorage())
  vibrate = vi.fn(() => true)
  stub('navigator', { vibrate })
  stub('window', { matchMedia: () => ({ matches: false }) })
})

afterEach(() => {
  for (const name of ['localStorage', 'navigator', 'window', 'document']) {
    delete (globalThis as Record<string, unknown>)[name]
  }
  vi.resetModules()
})

describe('the preferences', () => {
  it('defaults haptics and large targets off, and the buzzer on', () => {
    expect(hapticsEnabled()).toBe(false)
    expect(largeTargetsEnabled()).toBe(false)
    expect(soundEnabled()).toBe(true)
  })

  it('round-trips each one', () => {
    setLargeTargetsEnabled(true)
    setHapticsEnabled(true)
    setSoundEnabled(false)
    expect(largeTargetsEnabled()).toBe(true)
    expect(hapticsEnabled()).toBe(true)
    expect(soundEnabled()).toBe(false)
    setLargeTargetsEnabled(false)
    setHapticsEnabled(false)
    setSoundEnabled(true)
    expect(largeTargetsEnabled()).toBe(false)
    expect(hapticsEnabled()).toBe(false)
    expect(soundEnabled()).toBe(true)
  })

  it('survives a localStorage that throws on every access', () => {
    const boom = (): never => {
      throw new Error('SecurityError')
    }
    stub('localStorage', { getItem: boom, setItem: boom, removeItem: boom })
    expect(() => setHapticsEnabled(true)).not.toThrow()
    expect(() => setLargeTargetsEnabled(true)).not.toThrow()
    expect(hapticsEnabled()).toBe(false)
  })
})

describe('haptics', () => {
  it('says nothing until the player asks', () => {
    hapticTick()
    hapticConfirm()
    expect(vibrate).not.toHaveBeenCalled()
  })

  it('ticks once per tap when on', () => {
    setHapticsEnabled(true)
    hapticTick()
    expect(vibrate).toHaveBeenCalledWith(8)
  })

  it('confirms an ending with a double pulse', () => {
    setHapticsEnabled(true)
    hapticConfirm()
    expect(vibrate).toHaveBeenCalledWith([12, 40, 12])
  })

  it('respects a device that asks for reduced motion', () => {
    setHapticsEnabled(true)
    stub('window', { matchMedia: () => ({ matches: true }) })
    hapticTick()
    expect(vibrate).not.toHaveBeenCalled()
  })

  it('survives a device with no vibration API', () => {
    setHapticsEnabled(true)
    stub('navigator', {})
    expect(() => hapticTick()).not.toThrow()
  })

  it('survives a vibration call that throws', () => {
    setHapticsEnabled(true)
    stub('navigator', {
      vibrate: () => {
        throw new Error('NotAllowedError')
      },
    })
    expect(() => hapticTick()).not.toThrow()
  })
})

describe('the shared store', () => {
  it('writes the target mode to the document so the stylesheet can scale', async () => {
    const dataset: Record<string, string> = {}
    stub('document', { documentElement: { dataset } })
    stub('window', { addEventListener: () => {}, matchMedia: () => ({ matches: false }) })
    vi.resetModules()
    const { setTablePrefs } = await import('../../state/useTablePrefs')

    setTablePrefs({ largeTargets: true })
    expect(dataset.targets).toBe('large')
    setTablePrefs({ largeTargets: false })
    expect(dataset.targets).toBe('normal')
  })

  it('persists all three through one call', async () => {
    stub('document', { documentElement: { dataset: {} } })
    stub('window', { addEventListener: () => {}, matchMedia: () => ({ matches: false }) })
    vi.resetModules()
    const { setTablePrefs } = await import('../../state/useTablePrefs')
    const device = await import('../device')

    setTablePrefs({ largeTargets: true, haptics: true, sound: false })
    expect(device.largeTargetsEnabled()).toBe(true)
    expect(device.hapticsEnabled()).toBe(true)
    expect(device.soundEnabled()).toBe(false)
  })
})
