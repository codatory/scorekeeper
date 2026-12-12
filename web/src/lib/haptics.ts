// A short tick per table action, opt-in and respectful of the device.
//
// Two gates before anything buzzes: the player asked for haptics, and the device
// has not asked for reduced motion. A vibration is motion, so a phone set to
// reduce it should not get one -- the same preference that switches off the flash
// animation switches this off too. Everything is guarded: a device that refuses
// vibration still scores.

import { hapticsEnabled } from './device'

function reducedMotion(): boolean {
  try {
    return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

/** The default tick: barely there, enough to feel a tap land. */
export function hapticTick(): void {
  pulse(8)
}

/** A longer double pulse for an act that ends something -- a finish, a fold. */
export function hapticConfirm(): void {
  pulse([12, 40, 12])
}

function pulse(pattern: number | number[]): void {
  if (!hapticsEnabled() || reducedMotion()) return
  try {
    if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return
    navigator.vibrate(pattern)
  } catch {
    /* no vibration on this device; the tap still counted */
  }
}
