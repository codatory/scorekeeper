import { ActiveGame, RoomState } from '../../domain/types'
import type { Action } from '../../state/actions'

/** What every scoring board needs, and nothing else. */
export interface BoardProps {
  state: RoomState
  game: ActiveGame
  dispatch: (action: Action) => void
  /** The TV renders its own layout, but a phone can also spectate. */
  readOnly?: boolean
}

/** 0..max inclusive, for bid and trick grids. */
export function upTo(max: number): number[] {
  return Array.from({ length: max + 1 }, (_, n) => n)
}

/**
 * Roster display with the graceful fallback: a participant whose roster row
 * went away shows the id, never a crash and never a raw "undefined". One
 * definition for every board, so the views cannot drift apart.
 */
export function rosterName(state: RoomState, id: string): string {
  return state.roster[id]?.name || id
}

export function rosterColor(state: RoomState, id: string): string | undefined {
  return state.roster[id]?.color
}
