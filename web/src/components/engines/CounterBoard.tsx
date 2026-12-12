import { useState } from 'react'
import { hasElement } from '../../elements'
import { clampTrackValue, liveCounterView, storedTrack } from '../../elements/tracks'
import { bumpTrack, setTrack } from '../../state/actions'
import { elementsFor } from '../../templates'
import { NumberSheet } from '../NumberSheet'
import { entityName } from '../roster'
import { CribbageBoard } from '../elements/Cribbage'
import { TrackTile, trackLabel } from '../elements/Tracks'
import type { BoardProps } from './types'

/**
 * Live counters. A thin shell over the track tile the television shares; the
 * shell owns only the entry sheet, the first-tap rule and the game's bounds.
 */
export function CounterBoard({ state, game, dispatch, readOnly }: BoardProps) {
  const view = liveCounterView(game)
  const [editing, setEditing] = useState<{ player: string; track: string } | null>(null)
  // Cribbage is the same engine counting up: the composition swaps the widget,
  // not the routing, so the taps stay counter deltas on the primary track.
  if (hasElement(elementsFor(game), 'cribbage')) {
    return <CribbageBoard state={state} game={game} dispatch={dispatch} readOnly={readOnly} />
  }
  const valueOf = (player: string, track: string) =>
    view.rows.find((row) => row.player_id === player)?.tracks.find((cell) => cell.name === track)?.value ?? 0

  /**
   * A fresh Commander game stores nothing: the 40 life is a template default the
   * derived view supplies. A delta must therefore become an absolute write until
   * the track has a value of its own, or the first tap would take a player from
   * 40 to -3 instead of 37.
   *
   * The floor and ceiling are enforced here, where a tap becomes an event: the
   * reducer keeps summing deltas so concurrent offline taps still commute.
   */
  const bump = (player: string, track: string, delta: number) => {
    const current = valueOf(player, track)
    const target = clampTrackValue(game.config, track, current + delta)
    if (storedTrack(game, player, track) === undefined) {
      dispatch(setTrack(state, game, player, track, target))
      return
    }
    const adjusted = target - current
    if (adjusted === 0) return
    dispatch(bumpTrack(state, player, track, adjusted))
  }

  return (
    <div className="flex flex-col gap-3">
      {view.rows.map((row) => (
        <TrackTile
          key={row.player_id}
          state={state}
          config={game.config}
          row={row}
          primary={view.primary}
          readOnly={readOnly}
          onBump={bump}
          onEdit={(player, track) => setEditing({ player, track })}
        />
      ))}

      {editing ? (
        <NumberSheet
          // Keyed per seat and track: the sheet sits at a fixed position, so
          // without a key the previous seat's typed value would carry over.
          key={`${editing.player}:${editing.track}`}
          title={`${entityName(state, game.config, editing.player)} \u2014 ${trackLabel(editing.track)}`}
          value={valueOf(editing.player, editing.track)}
          onDismiss={() => setEditing(null)}
          onSave={(value) =>
            dispatch(
              setTrack(state, game, editing.player, editing.track, clampTrackValue(game.config, editing.track, value)),
            )
          }
        />
      ) : null}
    </div>
  )
}
