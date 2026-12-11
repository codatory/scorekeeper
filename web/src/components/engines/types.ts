import type { ActiveGame, RoomState } from '../../domain/types'
import type { Action } from '../../state/actions'

/** What every scoring board needs, and nothing else. */
export interface BoardProps {
  state: RoomState
  game: ActiveGame
  dispatch: (action: Action) => void
  /** The TV renders its own layout, but a phone can also spectate. */
  readOnly?: boolean
}
