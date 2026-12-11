// Outbox coalescing: what a burst of taps turns into before it hits the wire.
//
// Rapid input (live-counter +1 spam, stepping through Oh Hell bids) would
// otherwise send one frame per tap. Merging on the client keeps the TV smooth and
// the log small, and it is only safe under two rules:
//
//  1. Only events the server has definitely not seen may be merged. An event that
//     is already in flight keeps its own id; merging it into a fresh id would make
//     the server's dedup ring drop the merged event and lose the difference.
//  2. Anything that changes the *meaning* of a cell key -- which game is active,
//     which round is current -- is a barrier and ends the mergeable run.

import { EventTypes, ScoreEvent } from '../domain/types'

/** Structural events whose ordering relative to everything else is load-bearing. */
const BARRIERS: ReadonlySet<string> = new Set<string>([
  EventTypes.PlayerUpsert,
  EventTypes.GameStarted,
  EventTypes.RoundStateSet,
  EventTypes.GameFinished,
  EventTypes.PresetUpsert,
  EventTypes.PresetDelete,
  EventTypes.ClockSet,
  EventTypes.BracketSet,
  EventTypes.BracketResult,
])

/** Mirrors protocol.MaxEventsPerFrame on the server. */
export const MaxEventsPerFrame = 256

/** Mirrors the server's 64 KiB read limit, leaving room for the frame envelope. */
export const MaxFrameBytes = 64 * 1024 - 1024

export function isBarrier(event: ScoreEvent): boolean {
  return BARRIERS.has(event.type)
}

/**
 * Merges a run of unsent events. Order is preserved and the first surviving
 * position of a merged cell is kept, so a reader can still follow the story of
 * the burst.
 *
 * - `SCORE_DELTA` on one cell sums; a sum of zero disappears entirely.
 * - `SCORE_SET` / `ROUND_FIELD_SET` on one cell collapse to the newest value and
 *   carry the newest `event_id`, which is what LWW compares.
 * - A barrier flushes the run: nothing after it merges with anything before it.
 */
export function coalesce(events: ScoreEvent[]): ScoreEvent[] {
  const slots: (ScoreEvent | null)[] = []
  // cell key -> slot index that can still absorb a follow-up for that cell
  let mergeable = new Map<string, number>()

  for (const raw of events) {
    const event = cloneEvent(raw)
    if (isBarrier(event)) {
      slots.push(event)
      mergeable = new Map()
      continue
    }

    const key = cellKey(event)
    const at = key === null ? undefined : mergeable.get(key)
    if (key === null || at === undefined || slots[at] === null) {
      if (key !== null) mergeable.set(key, slots.length)
      slots.push(event)
      continue
    }

    const prev = slots[at]!
    if (event.type === EventTypes.ScoreDelta && prev.type === EventTypes.ScoreDelta) {
      const sum = deltaOf(prev) + deltaOf(event)
      if (sum === 0) {
        // +1 then -1 leaves no trace, so the log does not record a tap nobody
        // can see the effect of.
        slots[at] = null
        mergeable.delete(key)
        continue
      }
      prev.payload = { ...prev.payload, delta: sum }
      continue
    }
    // Newest write wins outright, and its event_id has to travel with it or a
    // later legitimate edit could lose to the stale id.
    slots[at] = event
  }

  return slots.filter((e): e is ScoreEvent => e !== null)
}

/**
 * Splits a coalesced run into frames the server will accept: at most
 * `MaxEventsPerFrame` events and comfortably under the frame size limit, so one
 * long offline backlog flushes as several frames instead of being rejected whole.
 */
export function chunkForSend(
  events: ScoreEvent[],
  maxEvents: number = MaxEventsPerFrame,
  maxBytes: number = MaxFrameBytes,
): ScoreEvent[][] {
  const chunks: ScoreEvent[][] = []
  let chunk: ScoreEvent[] = []
  let bytes = 0
  for (const event of events) {
    const size = estimateBytes(event)
    if (chunk.length > 0 && (chunk.length >= maxEvents || bytes + size > maxBytes)) {
      chunks.push(chunk)
      chunk = []
      bytes = 0
    }
    chunk.push(event)
    bytes += size
  }
  if (chunk.length > 0) chunks.push(chunk)
  return chunks
}

function estimateBytes(event: ScoreEvent): number {
  try {
    // Byte length, not character length: a player name with emoji or CJK costs
    // up to four bytes per character on the wire, and the server enforces a hard
    // read limit on the frame, so undercounting gets the whole batch refused.
    return new TextEncoder().encode(JSON.stringify(event)).length
  } catch {
    // A payload that will not serialise must not slip through the size guard.
    // Infinity says that for whatever cap the caller passed; returning the
    // module default would let a caller with a tighter cap build an oversized
    // frame anyway.
    return Infinity
  }
}

/**
 * Identity of the cell an event writes. Returns null for anything that must not
 * be merged. Omitted `round` / `track` are kept distinct from explicit values
 * rather than resolved, because the coalescer has no state to resolve them
 * against -- a missed merge costs a byte, a wrong merge costs a score.
 */
function cellKey(event: ScoreEvent): string | null {
  const p = event.payload as Record<string, unknown>
  const player = typeof p.player_id === 'string' ? p.player_id : null
  if (player === null) return null
  const round = p.round === undefined || p.round === null ? '' : String(p.round)
  switch (event.type) {
    case EventTypes.ScoreDelta: {
      if (typeof p.delta !== 'number' || !Number.isFinite(p.delta)) return null
      const track = p.track === undefined || p.track === null ? '' : String(p.track)
      return `d|${player}|${round}|${track}|${event.actor_id}`
    }
    case EventTypes.ScoreSet: {
      const track = p.track === undefined || p.track === null ? '' : String(p.track)
      return `s|${player}|${round}|${track}|${event.actor_id}`
    }
    case EventTypes.RoundFieldSet: {
      if (typeof p.field !== 'string') return null
      return `f|${player}|${round}|${p.field}|${event.actor_id}`
    }
    default:
      return null
  }
}

function deltaOf(event: ScoreEvent): number {
  const delta = (event.payload as Record<string, unknown>).delta
  return typeof delta === 'number' && Number.isFinite(delta) ? delta : 0
}

function cloneEvent(event: ScoreEvent): ScoreEvent {
  // A full copy, not a two-level spread: merging rewrites `payload`, and a shallow
  // clone would leave any nested payload object shared with the caller's event,
  // so the merge would edit the event still sitting in the caller's array.
  return structuredClone(event)
}
