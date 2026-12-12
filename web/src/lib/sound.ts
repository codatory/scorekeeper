// One short buzzer for a clock that ran out.
//
// Created lazily and only ever called from a render that followed a tap, so the
// browser's autoplay policy has already been satisfied by the gesture that
// started the clock. Everything is guarded: a buzzer is a nicety, and a phone
// that refuses WebAudio must still show the flash.

import { soundEnabled } from './device'

let context: AudioContext | null = null

export async function buzz(): Promise<void> {
  if (!soundEnabled()) return
  try {
    if (typeof window === 'undefined' || !window.AudioContext) return
    context ??= new window.AudioContext()
    // A context created suspended has a frozen currentTime, so the oscillator
    // window has to be sampled *after* the resume settles or the buzz is scheduled
    // in the past and never sounds. The resume is awaited and caught here: an
    // unawaited rejection would escape a function meant never to throw.
    if (context.state === 'suspended') await context.resume().catch(() => undefined)
    const now = context.currentTime
    const oscillator = context.createOscillator()
    const gain = context.createGain()
    oscillator.type = 'square'
    oscillator.frequency.value = 880
    gain.gain.setValueAtTime(0.0001, now)
    gain.gain.exponentialRampToValueAtTime(0.18, now + 0.01)
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.4)
    oscillator.connect(gain)
    gain.connect(context.destination)
    oscillator.start(now)
    oscillator.stop(now + 0.45)
  } catch {
    /* no audio on this device; the flash still fires */
  }
}
