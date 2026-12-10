import { useState } from 'react'
import { liveCounterView } from '../../domain/derive'
import { LIFE_TRACK, POISON_LETHAL, POISON_TRACK } from '../../domain/types'
import { bumpTrack, setTrack } from '../../state/actions'
import { formatScore } from '../../lib/format'
import { Button, PlayerToken } from '../ui'
import { NumberSheet } from '../NumberSheet'
import { rosterColor, rosterName, type BoardProps } from './types'

const TRACK_LABEL: Record<string, string> = {
  life: 'Life',
  commander: 'Commander damage',
  poison: 'Poison',
  score: 'Score',
}

const DAMAGE = [-10, -5, -3, -1, 1, 5]

function trackLabel(track: string): string {
  // Track names come from template config, so the lookup must not walk the
  // prototype: a track called "constructor" has to fall through to its own
  // capitalised name rather than to Object.prototype.constructor.
  return Object.hasOwn(TRACK_LABEL, track)
    ? TRACK_LABEL[track]
    : track.charAt(0).toUpperCase() + track.slice(1)
}

/**
 * Live counters: a big life total you can hit one-handed, the damage jumps a
 * Commander table actually reaches for, and exact entry for everything else.
 */
export function CounterBoard({ state, game, dispatch, readOnly }: BoardProps) {
  const view = liveCounterView(game)
  const [editing, setEditing] = useState<{ player: string; track: string } | null>(null)
  const name = (id: string) => rosterName(state, id)
  const valueOf = (player: string, track: string) =>
    view.rows.find((row) => row.player_id === player)?.tracks.find((cell) => cell.name === track)?.value ?? 0

  /**
   * A fresh Commander game stores nothing: the 40 life is a template default the
   * derived view supplies. A delta must therefore become an absolute write until
   * the track has a value of its own, or the first tap would take a player from
   * 40 to -3 instead of 37.
   */
  const bump = (player: string, track: string, delta: number) => {
    // Own-property lookups: the boundary refuses prototype-member ids, but the
    // view layer stays defensive -- a key shadowing an Object.prototype member
    // must read as "no value of its own", never as the inherited function.
    const stored =
      Object.hasOwn(game.counters, player) && Object.hasOwn(game.counters[player], track)
        ? game.counters[player][track]
        : undefined
    if (stored === undefined) {
      dispatch(setTrack(state, game, player, track, valueOf(player, track) + delta))
      return
    }
    dispatch(bumpTrack(state, player, track, delta))
  }

  return (
    <div className="flex flex-col gap-3">
      {view.rows.map((row) => {
        const life = row.tracks.find((cell) => cell.name === LIFE_TRACK)
        const poison = row.tracks.find((cell) => cell.name === POISON_TRACK)
        const others = row.tracks.filter((cell) => cell.name !== LIFE_TRACK)
        // The same lethality gameResult applies: life at zero, or the ten-
        // poison Commander rule. A poisoned-out player must not wear the crown.
        const out = (life != null && life.value <= 0) || (poison != null && poison.value >= POISON_LETHAL)
        return (
          <div key={row.player_id} className="card p-3">
            <div className="flex items-center gap-3">
              <PlayerToken name={name(row.player_id)} color={rosterColor(state, row.player_id)} />
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{name(row.player_id)}</div>
                {out ? <div className="text-xs text-crimson">out</div> : null}
              </div>
              {life ? (
                <button
                  type="button"
                  disabled={readOnly}
                  onClick={() => setEditing({ player: row.player_id, track: LIFE_TRACK })}
                  className="num px-2 text-4xl font-semibold"
                  aria-label={`${name(row.player_id)} life`}
                >
                  {formatScore(life.value)}
                </button>
              ) : null}
            </div>

            {life ? (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {DAMAGE.map((delta) => (
                  <Button
                    key={delta}
                    size="sm"
                    className="num min-w-12"
                    disabled={readOnly}
                    onClick={() => bump(row.player_id, LIFE_TRACK, delta)}
                  >
                    {delta > 0 ? `+${delta}` : `\u2212${Math.abs(delta)}`}
                  </Button>
                ))}
              </div>
            ) : null}

            {others.length > 0 ? (
              <div className="mt-3 flex flex-col gap-1">
                {others.map((cell) => (
                  <div key={cell.name} className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-sm text-muted">{trackLabel(cell.name)}</span>
                    <Button size="sm" className="tap" disabled={readOnly} onClick={() => bump(row.player_id, cell.name, -1)} aria-label={`Decrease ${trackLabel(cell.name)}`}>
                      &#8722;
                    </Button>
                    <button
                      type="button"
                      disabled={readOnly}
                      onClick={() => setEditing({ player: row.player_id, track: cell.name })}
                      className="num w-12 text-center text-xl font-semibold"
                      aria-label={`${name(row.player_id)} ${trackLabel(cell.name)}`}
                    >
                      {formatScore(cell.value)}
                    </button>
                    <Button size="sm" className="tap" disabled={readOnly} onClick={() => bump(row.player_id, cell.name, 1)} aria-label={`Increase ${trackLabel(cell.name)}`}>
                      +
                    </Button>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        )
      })}

      {editing ? (
        <NumberSheet
          title={`${name(editing.player)} \u2014 ${trackLabel(editing.track)}`}
          value={valueOf(editing.player, editing.track)}
          onDismiss={() => setEditing(null)}
          onSave={(value) => dispatch(setTrack(state, game, editing.player, editing.track, value))}
        />
      ) : null}
    </div>
  )
}
