import { afterAll, describe, expect, it } from 'vitest'
import { deviceId } from '../device'

describe('deviceId', () => {
  afterAll(() => {
    delete (globalThis as Record<string, unknown>).localStorage
  })

  it('keeps one id for the session when localStorage throws', () => {
    // Private browsing and locked-down in-app browsers throw on every access.
    // Without a session cache every event this phone emits would carry its own
    // actor_id, which is exactly what the reducer stamps into the log.
    const boom = (): never => {
      throw new Error('SecurityError')
    }
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: { getItem: boom, setItem: boom, removeItem: boom },
    })

    const first = deviceId()
    expect(deviceId()).toBe(first)
    expect(first).toMatch(/^cli_/)
  })
})
