// The tournament panel: draw a bracket, play its matches, record its results.
//
// The draw is derived (elements/bracket.ts), so this only renders it and emits the
// two events that are canonical: the declaration and a result. "Play" starts a
// two-player game; the result is recorded explicitly, because a finished game
// does not know which match it was.

import { useState } from 'react'
import type { RoomState } from '../domain/types'
import { BRACKET_FORMATS, bracketProblem, bracketView, type BracketFormat, type Match } from '../elements/bracket'
import { genericTemplate } from '../templates'
import { genericConfig } from '../elements/generic'
import { recordMatchResult, setBracket, startGame, type Action } from '../state/actions'
import { cx } from '../lib/cx'
import { Button, Field, Select, TextInput } from './ui'

const SIDE_LABEL: Record<Match['side'], string> = {
  W: 'Winners',
  L: 'Losers',
  GF: 'Grand final',
  S: 'Round',
}

/** The format and round controls, shared by the first draw and a re-draw. */
function DrawForm({
  format,
  rounds,
  onFormat,
  onRounds,
}: {
  format: BracketFormat
  rounds: string
  onFormat: (format: BracketFormat) => void
  onRounds: (rounds: string) => void
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="Format">
        <Select value={format} onChange={(event) => onFormat(event.target.value as BracketFormat)}>
          {BRACKET_FORMATS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>
      </Field>
      {format === 'swiss' ? (
        <Field label="Rounds">
          <TextInput inputMode="numeric" value={rounds} onChange={(event) => onRounds(event.target.value)} />
        </Field>
      ) : null}
    </div>
  )
}

export function BracketPanel({
  state,
  dispatch,
}: {
  state: RoomState
  dispatch: (action: Action) => void
}) {
  const seated = state.player_order.filter((id) => state.roster[id] && state.roster[id].active !== false)
  const [open, setOpen] = useState(false)
  const [format, setFormat] = useState<BracketFormat>('single')
  const [rounds, setRounds] = useState('4')
  // null means "untouched, everyone seated". Once the host toggles a chip the
  // list is explicit, so deselecting the last player stays deselected instead of
  // snapping back to all-selected.
  const [picked, setPicked] = useState<string[] | null>(null)
  // A re-draw discards every recorded result and cannot be undone, so it asks
  // twice when there is something to lose.
  const [confirmDraw, setConfirmDraw] = useState(false)
  const bracket = state.bracket

  const chosen = (picked ?? seated).filter((id) => seated.includes(id))
  // Normalised once, so the value validated is the value dispatched: Number('3.5')
  // is truthy and would pass a range check only to be refused by the reducer.
  const roundCount = Math.trunc(Number(rounds)) || 0
  const problem = bracketProblem(format, chosen.length, roundCount)
  const hasResults = bracket !== null && Object.keys(bracket.results).length > 0

  const toggle = (id: string) =>
    setPicked((current) => {
      const base = current ?? seated
      return base.includes(id) ? base.filter((x) => x !== id) : [...base, id]
    })

  const draw = () => {
    if (problem) return
    if (hasResults && !confirmDraw) {
      setConfirmDraw(true)
      return
    }
    dispatch(setBracket(format, chosen, format === 'swiss' ? roundCount || 1 : 0))
    setOpen(false)
    setConfirmDraw(false)
    setPicked(null)
  }

  const play = (match: Match) => {
    const players = [match.a, match.b].filter((id): id is string => id !== null)
    const config = genericConfig({ game_title: `Match ${match.id}` })
    dispatch(startGame(state, genericTemplate(config), players, config))
  }

  const form = (
    <>
      <DrawForm format={format} rounds={rounds} onFormat={setFormat} onRounds={setRounds} />
      <div className="flex flex-wrap gap-2">
        {seated.map((id) => {
          const player = state.roster[id]
          const on = chosen.includes(id)
          return (
            <button
              key={id}
              type="button"
              aria-pressed={on}
              className={cx('chip tap px-3', !on && 'opacity-45')}
              onClick={() => toggle(id)}
            >
              {player.name}
            </button>
          )
        })}
      </div>
      {problem ? <p className="text-sm text-crimson">{problem}</p> : null}
      {hasResults && confirmDraw ? (
        <p className="text-sm text-crimson">
          This discards the {Object.keys(bracket!.results).length} recorded results. Tap Draw again to confirm.
        </p>
      ) : null}
      <Button variant="primary" disabled={problem !== null} onClick={draw}>
        {hasResults && confirmDraw ? 'Draw anyway' : 'Draw the bracket'}
      </Button>
    </>
  )

  if (!bracket) {
    return (
      <div className="card flex flex-col gap-3 p-3">
        <div className="flex items-center gap-2">
          <h3 className="display text-lg">Tournament</h3>
          <Button
            size="sm"
            className="ml-auto"
            onClick={() => {
              setOpen(!open)
              setConfirmDraw(false)
            }}
          >
            {open ? 'Close' : 'Draw one'}
          </Button>
        </div>
        {open ? (
          form
        ) : (
          <p className="text-sm text-muted">
            Single or double elimination, or swiss pairings over the night. Results are recorded as events, so the
            draw is the same on every phone.
          </p>
        )}
      </div>
    )
  }

  const view = bracketView(bracket)
  const nameOf = (id: string | null) => (id === null ? '—' : state.roster[id]?.name || id)
  const groups = new Map<string, Match[]>()
  for (const match of view.matches) {
    const key = `${match.side}${match.round}`
    groups.set(key, [...(groups.get(key) ?? []), match])
  }

  return (
    <div className="card flex flex-col gap-3 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="display text-lg">
          {BRACKET_FORMATS.find((option) => option.value === view.format)?.label}
        </h3>
        {view.champion ? <span className="pill text-brass">Champion: {nameOf(view.champion)}</span> : null}
        <Button
          size="sm"
          variant="quiet"
          className="ml-auto"
          onClick={() => {
            setOpen(!open)
            setConfirmDraw(false)
            // A stale partial selection must not silently drive the next draw.
            setPicked(null)
          }}
        >
          {open ? 'Close' : 'New draw'}
        </Button>
      </div>

      {open ? <div className="flex flex-col gap-2 rounded-xl border border-rule p-2">{form}</div> : null}

      <div className="flex gap-3 overflow-x-auto pb-1">
        {[...groups.entries()].map(([key, matches]) => {
          const first = matches[0]!
          return (
            <div key={key} className="flex min-w-44 flex-col gap-2">
              <h4 className="text-xs font-medium uppercase tracking-wide text-muted">
                {SIDE_LABEL[first.side]} {first.side === 'GF' ? '' : first.round}
              </h4>
              {matches.map((match) => (
                <div key={match.id} className="rounded-xl border border-rule p-2 text-sm">
                  <div className="num text-xs text-muted">{match.id}</div>
                  {[match.a, match.b].map((id, index) => (
                    <div
                      key={`${match.id}-${index}`}
                      className={cx('flex items-center gap-1', match.winner !== null && match.winner === id && 'text-brass')}
                    >
                      <span className="min-w-0 flex-1 truncate">{nameOf(id)}</span>
                      {match.winner === id ? <span aria-hidden="true">&#10003;</span> : null}
                      {/* Still tappable after a result: a mis-tap must be
                          correctable, and the reducer overwrites per match. */}
                      {id !== null && match.ready ? (
                        <Button
                          size="sm"
                          variant="quiet"
                          aria-label={`Record ${nameOf(id)} as the winner of ${match.id}`}
                          onClick={() => dispatch(recordMatchResult(match.id, id))}
                        >
                          {match.winner === null ? 'won' : match.winner === id ? 'won' : 'change'}
                        </Button>
                      ) : null}
                    </div>
                  ))}
                  {match.bye ? <div className="text-xs text-muted">bye</div> : null}
                  {match.ready && match.winner === null && !match.bye ? (
                    <Button size="sm" className="mt-1 w-full" onClick={() => play(match)}>
                      Play
                    </Button>
                  ) : null}
                </div>
              ))}
            </div>
          )
        })}
      </div>

      {view.format === 'swiss' ? (
        <div>
          <h4 className="mb-1 text-sm font-medium text-muted">Standings</h4>
          <ol className="flex flex-col gap-1">
            {view.standings.map((row) => (
              <li key={row.player_id} className="ruled flex items-baseline gap-2 py-1 text-sm">
                <span className="min-w-0 flex-1 truncate">{nameOf(row.player_id)}</span>
                <span className="num">
                  {row.wins}&ndash;{row.losses}
                </span>
              </li>
            ))}
          </ol>
        </div>
      ) : null}
    </div>
  )
}
