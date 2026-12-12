// Device identity and the small amount of localStorage the app keeps.
//
// Nothing game-related lives here: canonical state is IndexedDB's job. This is
// only the per-device client id (which the reducer stamps as actor_id) and the
// handful of preferences a phone should remember between nights.

import { ulid } from '../sync/ulid'

const CLIENT_KEY = 'scorekeeper:client'
const LOCAL_KEY = 'scorekeeper:local-room'
const LAST_KEY = 'scorekeeper:last-room'

/**
 * The per-device table preferences. Exported so the cross-tab store filters on
 * the same strings this module writes -- a private copy would silently stop
 * syncing if a key were ever renamed.
 */
export const SOUND_KEY = 'scorekeeper:sound'
export const TARGETS_KEY = 'scorekeeper:targets'
export const HAPTICS_KEY = 'scorekeeper:haptics'

function read(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    // Private browsing and some in-app browsers throw on any access.
    return null
  }
}

function write(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    /* preferences are disposable; a throw here must not break a game night */
  }
}

/**
 * Cached so the id survives a localStorage that throws. Without it a phone in
 * private browsing would mint a fresh actor_id for every single event.
 */
let sessionDeviceId: string | null = null

/** Stable per device, so every event this phone emits shares one actor_id. */
export function deviceId(): string {
  if (sessionDeviceId) return sessionDeviceId
  const existing = read(CLIENT_KEY)
  if (existing) {
    sessionDeviceId = existing
    return existing
  }
  const id = `cli_${ulid()}`
  write(CLIENT_KEY, id)
  sessionDeviceId = id
  return id
}

/** The room this phone is playing offline, if any. One local table at a time. */
export function localRoom(): string | null {
  return read(LOCAL_KEY)
}

export function setLocalRoom(code: string | null): void {
  write(LOCAL_KEY, code)
}

export function lastRoom(): string | null {
  return read(LAST_KEY)
}

export function rememberRoom(code: string): void {
  write(LAST_KEY, code)
}

/**
 * Whether this phone buzzes when a clock runs out. On by default -- a timer
 * nobody hears is just a clock -- and remembered per device, not per room, so
 * muting is a personal choice that does not silence the table.
 */
export function soundEnabled(): boolean {
  return read(SOUND_KEY) !== 'off'
}

export function setSoundEnabled(on: boolean): void {
  write(SOUND_KEY, on ? null : 'off')
}

/**
 * Large-target mode: bigger tap minimums for the table phone, held at arm's
 * length or by someone who needs a bigger target. Off by default -- the layout
 * already meets the 44px minimum, and this is for when that is not enough.
 */
export function largeTargetsEnabled(): boolean {
  return read(TARGETS_KEY) === 'large'
}

export function setLargeTargetsEnabled(on: boolean): void {
  write(TARGETS_KEY, on ? 'large' : null)
}

/**
 * Haptics: a short tick per table action. Opt-in, because a phone that buzzes on
 * every tap is a surprise nobody asked for, and a vibration is not something to
 * discover mid-hand.
 */
export function hapticsEnabled(): boolean {
  return read(HAPTICS_KEY) === 'on'
}

export function setHapticsEnabled(on: boolean): void {
  write(HAPTICS_KEY, on ? 'on' : null)
}
