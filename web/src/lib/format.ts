// Display formatting. Canonical state always holds exact numbers; this file only
// decides how they are printed.

/** Whole scores print bare; a half point is the only fraction any engine uses. */
export function formatScore(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1)
}

/** A delta always carries its sign, with a real minus so columns stay even. */
export function formatDelta(value: number): string {
  // A negative that rounds to zero prints as plain '0': an aligned column of
  // deltas should never show a minus sign next to nothing. formatScore rounds
  // the magnitude, so the check is on the formatted result.
  if (value < 0) {
    const formatted = formatScore(Math.abs(value))
    return formatted === '0.0' ? '0' : `\u2212${formatted}`
  }
  if (value > 0) return `+${formatScore(value)}`
  return '0'
}

/** An absent or unparseable stamp prints as nothing rather than "Invalid Date". */
function parseDate(iso: string): Date | null {
  if (!iso) return null
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? null : date
}

export function formatClock(iso: string): string {
  const date = parseDate(iso)
  return date ? date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : ''
}

export function formatDate(iso: string): string {
  const date = parseDate(iso)
  return date ? date.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }) : ''
}

/** Two letters for a player token; '?' for a blank or missing name. The id
 *  fallback is the caller's to make: this function never sees the id. */
export function initials(name: string | null | undefined): string {
  const words = (name ?? '').trim().split(/\s+/).filter((w) => w.length > 0)
  if (words.length === 0) return '?'
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase()
  return (words[0][0] + words[words.length - 1][0]).toUpperCase()
}

export function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}
