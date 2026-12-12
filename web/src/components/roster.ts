// Roster display, the one way, shared by every board and television view.

import type { RoomState } from '../domain/types'
import { teamById } from '../elements/teams'
import { bossSeatOf } from '../elements/tracks'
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

/**
 * A seat's display identity, including a seat the table owns rather than a
 * person: a partnership in a team game, or the shared counter a co-op game
 * declared. One resolver, so the name and the colour can never disagree about
 * which seat they are describing, and a caller needs one lookup rather than two.
 */
export function entitySeat(
  state: RoomState,
  config: Record<string, unknown>,
  id: string,
): { name: string; color: string | undefined } {
  const team = teamById(config, id)
  if (team) return { name: team.name, color: team.color || undefined }
  const boss = bossSeatOf(config)
  if (boss !== null && boss.id === id) return { name: boss.name, color: boss.color }
  return { name: rosterName(state, id), color: rosterColor(state, id) }
}

export function entityName(state: RoomState, config: Record<string, unknown>, id: string): string {
  return entitySeat(state, config, id).name
}

export function entityColor(state: RoomState, config: Record<string, unknown>, id: string): string | undefined {
  return entitySeat(state, config, id).color
}
