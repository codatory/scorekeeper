// The table's per-device preferences, shared as a tiny external store so the
// settings panel, the timer's mute button and the CSS agree without a provider in
// every route. Same shape as useTheme: read once, apply to the document, notify.
//
// These are personal, not room state: muting your phone or enlarging your targets
// must not change anybody else's table.

import { useSyncExternalStore } from 'react'
import {
  HAPTICS_KEY,
  SOUND_KEY,
  TARGETS_KEY,
  hapticsEnabled,
  largeTargetsEnabled,
  setHapticsEnabled,
  setLargeTargetsEnabled,
  setSoundEnabled,
  soundEnabled,
} from '../lib/device'

export interface TablePrefs {
  largeTargets: boolean
  haptics: boolean
  sound: boolean
}

const KEYS = [TARGETS_KEY, HAPTICS_KEY, SOUND_KEY]

const subscribers = new Set<() => void>()

function read(): TablePrefs {
  return { largeTargets: largeTargetsEnabled(), haptics: hapticsEnabled(), sound: soundEnabled() }
}

let current: TablePrefs = read()

function apply(): void {
  current = read()
  if (typeof document === 'undefined') return
  // The stylesheet scales the tap minimums from this attribute, so the mode is
  // one attribute write rather than a class on every button.
  document.documentElement.dataset.targets = current.largeTargets ? 'large' : 'normal'
}

function subscribe(onChange: () => void): () => void {
  subscribers.add(onChange)
  return () => {
    subscribers.delete(onChange)
  }
}

export function setTablePrefs(patch: Partial<TablePrefs>): void {
  if (patch.largeTargets !== undefined) setLargeTargetsEnabled(patch.largeTargets)
  if (patch.haptics !== undefined) setHapticsEnabled(patch.haptics)
  if (patch.sound !== undefined) setSoundEnabled(patch.sound)
  apply()
  for (const listener of subscribers) listener()
}

// Applied at import, before the first render, so a phone that asked for large
// targets does not paint a normal-sized board first.
apply()

if (typeof window !== 'undefined') {
  // A change made in another tab only reaches us as a storage event. The key
  // filter already limits this to our own preferences, so the storageArea check
  // is skipped: reading localStorage bare would throw on a browser that blocks
  // access, and the handler must not die before it re-reads the prefs.
  window.addEventListener('storage', (event) => {
    if (event.key === null || !KEYS.includes(event.key)) return
    apply()
    for (const listener of subscribers) listener()
  })
}

export function useTablePrefs(): TablePrefs & { set: (patch: Partial<TablePrefs>) => void } {
  const prefs = useSyncExternalStore(subscribe, () => current, () => current)
  return { ...prefs, set: setTablePrefs }
}
