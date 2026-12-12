// The tracks element's widgets: one player's counters in both skins.
//
// The phone tile is a big life total you can hit one-handed plus the damage
// jumps a Commander table reaches for; the television tile is the same numbers
// at poster size. Both read the same derived row, and "out" comes from the
// elimination element rather than being recomputed per view.

import type { ActiveGame, RoomState } from '../../domain/types'
import { isOut, isRace, outLabel } from '../../elements/elimination'
import { CRIBBAGE_TRACK } from '../../elements/cribbage'
import {
  COMMANDER_TRACK,
  LIFE_TRACK,
  POISON_TRACK,
  liveCounterView,
  quickDeltasOf,
  atTrackBound,
  type CounterRow,
} from '../../elements/tracks'
import { formatScore } from '../../lib/format'
import { cx } from '../../lib/cx'
import { entityColor, entityName } from '../roster'
import { Flash, TvPlayer, columnsFor } from '../tv'
import { Button, PlayerToken } from '../ui'

const TRACK_LABEL: Record<string, string> = {
  [LIFE_TRACK]: 'Life',
  [CRIBBAGE_TRACK]: 'Points',
  [COMMANDER_TRACK]: 'Commander damage',
  [POISON_TRACK]: 'Poison',
  score: 'Score',
}

/** One tone for both skins, so the tile and the wall cannot drift apart. */
export function outTone(config: Record<string, unknown>): string {
  return isRace(config) ? 'text-brass' : 'text-crimson'
}

export function trackLabel(track: string): string {
  // Track names come from template config, so the lookup must not walk the
  // prototype: a track called "constructor" has to fall through to its own
  // capitalised name rather than to Object.prototype.constructor.
  return Object.hasOwn(TRACK_LABEL, track)
    ? TRACK_LABEL[track]
    : track.charAt(0).toUpperCase() + track.slice(1)
}

export function TrackTile({
  state,
  config,
  row,
  primary = LIFE_TRACK,
  readOnly,
  onBump,
  onEdit,
}: {
  state: RoomState
  config: Record<string, unknown>
  row: CounterRow
  /** The track this game counts -- life, or cribbage points. */
  primary?: string
  readOnly?: boolean
  onBump: (playerId: string, track: string, delta: number) => void
  onEdit: (playerId: string, track: string) => void
}) {
  const name = entityName(state, config, row.player_id)
  const life = row.tracks.find((cell) => cell.name === primary)
  const others = row.tracks.filter((cell) => cell.name !== primary)
  const out = isOut(row, config)
  const deltas = quickDeltasOf(config)

  return (
    <div className="card p-3">
      <div className="flex items-center gap-3">
        <PlayerToken name={name} color={entityColor(state, config, row.player_id)} />
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium">{name}</div>
          {out ? (
            <div className={cx('text-xs', outTone(config))}>{outLabel(config)}</div>
          ) : null}
        </div>
        {life ? (
          <button
            type="button"
            disabled={readOnly}
            onClick={() => onEdit(row.player_id, primary)}
            className="num px-2 text-4xl font-semibold"
            aria-label={`${name} ${trackLabel(primary)}`}
          >
            {formatScore(life.value)}
          </button>
        ) : null}
      </div>

      {life ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {deltas.map((delta) => (
            <Button
              key={delta}
              size="sm"
              className="num min-w-12"
              // At the bound the tap clamps to a no-op; disabling says so rather
              // than leaving a button that looks broken.
              disabled={readOnly || atTrackBound(config, primary, life.value, delta)}
              onClick={() => onBump(row.player_id, primary, delta)}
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
              <Button
                size="sm"
                className="tap"
                disabled={readOnly}
                onClick={() => onBump(row.player_id, cell.name, -1)}
                aria-label={`Decrease ${trackLabel(cell.name)}`}
              >
                &#8722;
              </Button>
              <button
                type="button"
                disabled={readOnly}
                onClick={() => onEdit(row.player_id, cell.name)}
                className="num w-12 text-center text-xl font-semibold"
                aria-label={`${name} ${trackLabel(cell.name)}`}
              >
                {formatScore(cell.value)}
              </button>
              <Button
                size="sm"
                className="tap"
                disabled={readOnly}
                onClick={() => onBump(row.player_id, cell.name, 1)}
                aria-label={`Increase ${trackLabel(cell.name)}`}
              >
                +
              </Button>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}

export function TracksTv({ state, game }: { state: RoomState; game: ActiveGame }) {
  const view = liveCounterView(game)
  return (
    <div className={cx('grid gap-4', columnsFor(view.rows.length))}>
      {view.rows.map((row) => {
        const life = row.tracks.find((cell) => cell.name === view.primary)
        const others = row.tracks.filter((cell) => cell.name !== view.primary)
        // The same elimination rule the phone tile badges, so a poison-out
        // player reads as out on the wall too.
        const out = isOut(row, game.config)
        const tone = outTone(game.config)
        return (
          <div key={row.player_id} className="card flex flex-col items-center gap-2 p-5">
            <TvPlayer state={state} config={game.config} id={row.player_id} />
            {/* Crimson only when a life track exists and is at zero, or the
                elimination rule says out: a game without one shows a plain
                dash, never a dead-red "at zero". */}
            <Flash
              value={life?.value ?? null}
              className={cx('num text-8xl font-semibold', out && tone)}
            >
              {life ? formatScore(life.value) : '\u2014'}
            </Flash>
            {out ? <span className={cx('text-lg', tone)}>{outLabel(game.config)}</span> : null}
            {others.length > 0 ? (
              <div className="flex flex-wrap justify-center gap-3 text-lg">
                {others.map((cell) => (
                  <span key={cell.name} className="chip num">
                    {trackLabel(cell.name)} <Flash value={cell.value}>{formatScore(cell.value)}</Flash>
                  </span>
                ))}
              </div>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}
