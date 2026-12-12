// The cribbage element's widget: the pegging board, in both skins.
//
// The track is drawn from the derived fraction, the lines sit at the configured
// skunk and double-skunk points, and the crib marker follows the canonical dealer
// pointer. Every tap is a counter delta on the primary track, so undo and the
// offline outbox work exactly as they do for life.

import { useState } from 'react'
import type { ActiveGame, RoomState } from '../../domain/types'
import { PEGGING_JUMPS, CRIBBAGE_TRACK, cribbageView, type CribbageView } from '../../elements/cribbage'
import { bumpTrack, rotateDealer, type Action } from '../../state/actions'
import { formatScore } from '../../lib/format'
import { cx } from '../../lib/cx'
import { entityColor, entityName } from '../roster'
import { columnsFor } from '../tv'
import { NumberSheet } from '../NumberSheet'
import { Button, PlayerToken, tokenStyle } from '../ui'

const MARGIN_LABEL: Record<CribbageView['margin'], string> = {
  none: '',
  game: 'Game',
  skunk: 'Skunk',
  double_skunk: 'Double skunk',
}

/** The 121-point track with its lines and one peg per seat, in the seat's colour. */
function PegTrack({
  state,
  game,
  view,
  large,
}: {
  state: RoomState
  game: ActiveGame
  view: CribbageView
  large?: boolean
}) {
  const { target, skunk, double_skunk } = view.config
  const line = (points: number) => `${Math.max(0, Math.min(100, (points / target) * 100))}%`
  return (
    <div className={cx('relative w-full rounded-full bg-rule', large ? 'h-4' : 'h-3')}>
      {/* Keyed by position: a house config can put both lines on the same value,
          and keying on the value would drop one of them. */}
      {[double_skunk, skunk].map((points, index) => (
        <span
          key={index}
          className="absolute top-0 h-full w-0.5 bg-paper"
          style={{ left: line(points) }}
          aria-hidden="true"
        />
      ))}
      <span className="absolute right-0 top-0 h-full w-0.5 bg-brass" aria-hidden="true" />
      {view.rows.map((row) => (
        <span
          key={row.player_id}
          className={cx(
            'absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-paper',
            large ? 'h-7 w-7' : 'h-5 w-5',
          )}
          style={{ ...tokenStyle(entityColor(state, game.config, row.player_id)), left: line(row.points) }}
          aria-hidden="true"
        />
      ))}
    </div>
  )
}

export function CribbageBoard({
  state,
  game,
  dispatch,
  readOnly,
}: {
  state: RoomState
  game: ActiveGame
  dispatch: (action: Action) => void
  readOnly?: boolean
}) {
  const view = cribbageView(game)
  const [hand, setHand] = useState<string | null>(null)
  const pegging = view.config.entry_mode === 'pegging'

  return (
    <div className="flex flex-col gap-3">
      {view.winner ? (
        <div className="card border-brass p-3 text-center">
          <span className="display text-2xl text-brass">
            {MARGIN_LABEL[view.margin]} — {entityName(state, game.config, view.winner)}
          </span>
          <p className="text-xs text-muted">Finish the game to credit the night.</p>
        </div>
      ) : null}

      <div className="card flex flex-col gap-3 p-3">
        <div className="flex items-baseline justify-between gap-2">
          <h3 className="display text-lg">Pegging board</h3>
          <span className="num text-xs text-muted">
            {`${view.config.double_skunk} · ${view.config.skunk} · ${view.config.target}`}
          </span>
        </div>
        <PegTrack state={state} game={game} view={view} />
        {view.rows.map((row) => (
          <div key={row.player_id} className="flex flex-wrap items-center gap-2">
            <PlayerToken
              name={entityName(state, game.config, row.player_id)}
              color={entityColor(state, game.config, row.player_id)}
            />
            <span className="min-w-0 flex-1 truncate">
              {entityName(state, game.config, row.player_id)}
              {row.has_crib ? <span className="ml-1 text-xs text-brass">crib</span> : null}
            </span>
            <span className="num text-3xl font-semibold">{formatScore(row.points)}</span>
            {!readOnly ? (
              pegging ? (
                <span className="flex w-full flex-wrap gap-1">
                  {PEGGING_JUMPS.map((jump) => (
                    <Button
                      key={jump}
                      size="sm"
                      aria-label={`${entityName(state, game.config, row.player_id)} peg ${jump}`}
                      onClick={() => dispatch(bumpTrack(state, row.player_id, CRIBBAGE_TRACK, jump))}
                    >
                      +{jump}
                    </Button>
                  ))}
                </span>
              ) : (
                <Button size="sm" onClick={() => setHand(row.player_id)}>
                  Count hand
                </Button>
              )
            ) : null}
          </div>
        ))}
        {!readOnly ? (
          <Button size="sm" variant="quiet" onClick={() => dispatch(rotateDealer(game))}>
            Pass the deal
          </Button>
        ) : null}
      </div>

      {hand ? (
        <NumberSheet
          // Keyed per seat: the sheet sits at a fixed position in the tree, so
          // without a key React reuses the mounted instance and the previous
          // seat's typed total would be credited to this one.
          key={hand}
          title={`${entityName(state, game.config, hand)} — hand`}
          value={0}
          min={0}
          onDismiss={() => setHand(null)}
          onSave={(value) => dispatch(bumpTrack(state, hand, CRIBBAGE_TRACK, value))}
        />
      ) : null}
    </div>
  )
}

export function CribbageTv({ state, game }: { state: RoomState; game: ActiveGame }) {
  const view = cribbageView(game)
  return (
    <div className="card flex flex-col gap-5 p-6">
      <div className="flex flex-wrap items-baseline gap-4">
        <h2 className="display text-5xl">
          <span className="mr-2 text-brass" aria-hidden="true">
            &#9827;
          </span>
          Cribbage
        </h2>
        <span className="num text-2xl text-muted">
          {`to ${view.config.target} · skunk ${view.config.skunk} · double ${view.config.double_skunk}`}
        </span>
        {view.winner ? <span className="pill text-2xl text-brass">{MARGIN_LABEL[view.margin]}</span> : null}
      </div>

      <PegTrack state={state} game={game} view={view} large />

      <div className={cx('grid gap-4', columnsFor(view.rows.length))}>
        {view.rows.map((row) => (
          <div key={row.player_id} className="flex flex-col items-center gap-2">
            <span className="flex items-center gap-3 text-3xl">
              <PlayerToken
                name={entityName(state, game.config, row.player_id)}
                color={entityColor(state, game.config, row.player_id)}
                large
              />
              {entityName(state, game.config, row.player_id)}
              {row.has_crib ? <span className="text-xl text-brass">crib</span> : null}
            </span>
            <span className={cx('num text-8xl font-semibold', row.points >= view.config.target && 'text-brass')}>
              {formatScore(row.points)}
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}
