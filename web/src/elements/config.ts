// Defensive config readers, shared by every element.
//
// A template config arrives from three places: the setup form (which emits
// strings for numeric fields), a synced GAME_STARTED payload, and IndexedDB or
// bbolt storage written by an older build. None of them is typed, so every
// element parses its own slice through these helpers rather than trusting the
// shape. The semantics here are load-bearing: an absent or blank value is
// "not set", never a deliberate zero.

/** Reads an enumerated config value, falling back when it is missing or unknown. */
export function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback
}

/**
 * Absent, empty and unparseable are all "not set"; only a real number counts.
 * Number(null), Number('') and Number([]) are all 0, so an unset field must be
 * recognised as unset first.
 */
export function unset(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    (typeof value === 'string' && value.trim() === '') ||
    (Array.isArray(value) && value.length === 0)
  )
}

export function intIn(value: unknown, min: number, max: number, fallback: number): number {
  if (unset(value)) return fallback
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  const truncated = Math.trunc(n)
  return Math.min(max, Math.max(min, truncated))
}

/** The same reading without a clamp, for a threshold that has no declared bounds. */
export function numberOf(value: unknown): number | null {
  if (unset(value)) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

/**
 * A rule that defaults on is off only for an explicit false -- in any shape JSON
 * or a form emits. Used by the Hook, where an absent key must keep the rule.
 */
export function boolOff(value: unknown): boolean {
  return value === false || value === 'false' || value === '0' || value === 0
}

/**
 * A comma-separated setup field, trimmed and emptied of blanks. Categories and
 * round labels both arrive this way, as a string or as an already-split array.
 */
export function labelList(value: unknown): string[] {
  const raw = Array.isArray(value) ? value.map(String) : typeof value === 'string' ? value.split(',') : []
  return raw.map((s) => s.trim()).filter((s) => s.length > 0)
}
