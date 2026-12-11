// Roster display, the one way, shared by every board and television view.

import type { RoomState } from '../domain/types'
import { own } from '../lib/own'

/**
 * The graceful fallback: a participant whose roster row went away shows the id,
 * never a crash and never a raw "undefined". One definition for every view, so
 * they cannot drift apart. Own-property lookup, so an id shaped like a prototype
 * member cannot print "Object" where a name belongs.
 */
export function rosterName(state: RoomState, id: string): string {
  return own(state.roster, id)?.name || id
}

export function rosterColor(state: RoomState, id: string): string | undefined {
  return own(state.roster, id)?.color
}
