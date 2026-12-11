import { useState } from 'react'
import { RoomState } from '../domain/types'
import { PLAYER_COLORS } from '../lib/colors'
import { addPlayer, renamePlayer, setPlayerActive, setPlayerColor, type Action } from '../state/actions'
import { Button, PlayerToken, TextInput } from './ui'
import { cx } from '../lib/cx'

/**
 * Who is at the table. Removal only deactivates, because a player who leaves
 * early keeps the wins they already banked in the evening ledger.
 */
export function RosterPanel({
  state,
  dispatch,
  autoFocus = false,
}: {
  state: RoomState
  dispatch: (action: Action) => void
  autoFocus?: boolean
}) {
  const [draft, setDraft] = useState('')
  const players = state.player_order
  // A seat with no roster row behind it (partial or stale state) is not seated:
  // the rows below read name and colour straight off the entry.
  const active = players.filter((id) => state.roster[id] && state.roster[id].active !== false)
  const retired = players.filter((id) => state.roster[id]?.active === false)

  const add = () => {
    const name = draft.trim()
    if (!name) return
    dispatch(addPlayer(state, name))
    setDraft('')
  }

  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col">
        {active.map((id) => {
          const player = state.roster[id]
          return (
            <li key={id} className="ruled flex flex-wrap items-center gap-2 py-2">
              <PlayerToken name={player.name} color={player.color} />
              <input
                // Remounting on rename keeps the field honest: the canonical
                // name is the source of truth once another phone changes it.
                key={`${id}:${player.name}`}
                className="field min-w-0 flex-1 border-transparent bg-transparent focus:border-rule"
                defaultValue={player.name}
                maxLength={60}
                aria-label={`Name for ${player.name || id}`}
                onBlur={(event) => {
                  const next = event.target.value.trim()
                  const landed = Boolean(next && next !== player.name && dispatch(renamePlayer(state, id, next)))
                  if (!landed) {
                    // The edit did not land (client not hydrated), or there was
                    // nothing to change: snap the field back to the recorded
                    // name so it cannot keep showing a name the canonical state
                    // never took. An accepted edit remounts the field under its
                    // new key and shows the new name on its own.
                    event.target.value = player.name
                  }
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') (event.target as HTMLInputElement).blur()
                }}
              />
              <div className="flex gap-1" role="group" aria-label={`Colour for ${player.name}`}>
                {PLAYER_COLORS.map((color) => (
                  <button
                    key={color}
                    type="button"
                    title={color}
                    aria-pressed={player.color === color}
                    onClick={() => player.color !== color && dispatch(setPlayerColor(state, id, color))}
                    className={cx(
                      'h-6 w-6 rounded-full border border-rule',
                      player.color === color && 'leader-ring',
                    )}
                    style={{ backgroundColor: `var(--p-${color})` }}
                  />
                ))}
              </div>
              <Button size="sm" variant="quiet" onClick={() => dispatch(setPlayerActive(state, id, false))}>
                Remove
              </Button>
            </li>
          )
        })}
      </ul>

      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          add()
        }}
      >
        <TextInput
          value={draft}
          autoFocus={autoFocus}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="Player name"
          maxLength={40}
          aria-label="New player name"
        />
        <Button variant="primary" type="submit" disabled={draft.trim().length === 0}>
          Add
        </Button>
      </form>

      {retired.length > 0 ? (
        <div className="text-sm text-muted">
          <span className="font-medium">Stepped away:</span>{' '}
          {retired.map((id, index) => (
            <span key={id}>
              {index > 0 ? ', ' : ''}
              <button
                type="button"
                className="underline decoration-dotted"
                onClick={() => dispatch(setPlayerActive(state, id, true))}
              >
                {state.roster[id]?.name || id}
              </button>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  )
}
