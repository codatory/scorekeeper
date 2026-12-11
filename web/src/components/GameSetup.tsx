import { useMemo, useState } from 'react'
import { Engines, RoomState, type EngineKind, type Team } from '../domain/types'
import { TEMPLATES, configDefaults, templateById, type TemplateOption } from '../templates'
import { hasElement, minPlayersFor, previewFor } from '../elements'
import { defaultTeams, teamSetupProblem } from '../elements/teams'
import { startGame, type Action } from '../state/actions'
import { Button, Field, PlayerToken, Select, TextInput } from './ui'
import { TeamSetup } from './TeamSetup'
import { cx } from '../lib/cx'

// Keyed by the engine union, not string: a new engine with no label here is a
// type error, not a silent fallback.
const ENGINE_LABEL: Record<EngineKind, string> = {
  [Engines.RoundLedger]: 'Round ledger',
  [Engines.BidAndTrick]: 'Bid & trick',
  [Engines.LiveCounter]: 'Live counters',
  [Engines.CategoryTally]: 'Category tally',
  [Engines.Freeform]: 'Freeform',
}

/**
 * Starting a game is entirely data-driven: the template declares its options and
 * this form renders them, so adding a game never means adding a screen.
 */
export function GameSetup({
  state,
  dispatch,
  onStarted,
}: {
  state: RoomState
  dispatch: (action: Action) => void
  onStarted?: () => void
}) {
  const seated = state.player_order.filter((id) => state.roster[id] && state.roster[id].active !== false)
  const [templateId, setTemplateId] = useState(TEMPLATES[0].id)
  // Stored as an exclusion set so a player added while this form is open is
  // seated by default rather than silently left out.
  const [out, setOut] = useState<string[]>([])
  // Seat order is the participants array the game starts with: the dealer chip
  // and every board read it. Only explicit moves are stored, so a late arrival
  // takes the next free seat instead of being dropped from the order.
  const [order, setOrder] = useState<string[]>([])
  const seats = useMemo(() => {
    const kept = order.filter((id) => seated.includes(id))
    return [...kept, ...seated.filter((id) => !order.includes(id))]
  }, [order, seated])
  const participants = seats.filter((id) => !out.includes(id))
  const template = templateById(templateId) ?? TEMPLATES[0]
  // Only the edits are state. Everything else follows the template and the seat
  // count, so a late arrival changes the hand size under an option nobody touched.
  const [edits, setEdits] = useState<Record<string, unknown>>({})
  // A team game's partnerships are setup state too. Null means "the default
  // across-the-table split for whoever is seated", so a late arrival or a seat
  // move re-splits until the host actually edits a team.
  const [teamDraft, setTeamDraft] = useState<Team[] | null>(null)
  const usesTeams = hasElement(template.elements, 'teams')
  const teams = useMemo(
    () =>
      (teamDraft ?? defaultTeams(seats)).map((team) => ({
        ...team,
        members: team.members.filter((id) => participants.includes(id)),
      })),
    [teamDraft, seats, participants],
  )
  const config = useMemo(() => {
    const base: Record<string, unknown> = { ...configDefaults(template, participants.length), ...edits }
    if (usesTeams) base.teams = teams
    return base
  }, [template, participants.length, edits, usesTeams, teams])
  const setOption = (key: string, value: unknown) => setEdits((current) => ({ ...current, [key]: value }))

  // Both the preview and the seat minimum come from the composition, so a new
  // game never needs a branch in this form.
  const preview = useMemo(
    () => previewFor(template.elements, config, participants.length),
    [template, config, participants.length],
  )

  const needs = minPlayersFor(template.elements)
  const teamProblem = usesTeams ? teamSetupProblem(teams, participants) : null
  const ready = participants.length >= needs && teamProblem === null

  const pick = (id: string) =>
    setOut((current) => (current.includes(id) ? current.filter((x) => x !== id) : [...current, id]))

  const move = (id: string, direction: -1 | 1) => {
    const from = seats.indexOf(id)
    const to = from + direction
    if (from < 0 || to < 0 || to >= seats.length) return
    const next = [...seats]
    next.splice(from, 1)
    next.splice(to, 0, id)
    setOrder(next)
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-2 sm:grid-cols-2">
        {TEMPLATES.map((option) => {
          const selected = option.id === template.id
          return (
            <button
              key={option.id}
              type="button"
              aria-pressed={selected}
              onClick={() => {
                setTemplateId(option.id)
                setEdits({})
                setTeamDraft(null)
              }}
              className={cx(
                'card p-3 text-left transition',
                selected && 'leader-ring',
              )}
            >
              <div className="flex items-baseline justify-between gap-2">
                <span className="display text-lg">
                  {option.accent ? <span className="mr-1 text-crimson">{option.accent}</span> : null}
                  {option.title}
                </span>
                <span className="chip">{ENGINE_LABEL[option.engine]}</span>
              </div>
              <p className="mt-1 text-sm text-muted">{option.blurb}</p>
            </button>
          )
        })}
      </div>

      <div className="card flex flex-col gap-3 p-3">
        <h3 className="display text-lg">Setup</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          {template.options.map((option) => (
            <Field key={option.key} label={option.label} hint={option.hint}>
              <OptionControl option={option} value={config[option.key]} onChange={setOption} />
            </Field>
          ))}
        </div>
        {preview ? <p className="text-sm text-muted">{preview}</p> : null}
      </div>

      <div className="card flex flex-col gap-3 p-3">
        <h3 className="display text-lg">Who is playing?</h3>
        {seated.length === 0 ? (
          <p className="text-sm text-muted">Add players to the roster first.</p>
        ) : (
          <>
            <div className="flex flex-col gap-2">
              {seats.map((id, index) => {
                const player = state.roster[id]
                const inGame = !out.includes(id)
                return (
                  <div key={id} className="flex items-center gap-2">
                    <span className="num w-5 shrink-0 text-center text-sm text-muted" aria-hidden="true">
                      {index + 1}
                    </span>
                    <button
                      type="button"
                      aria-pressed={inGame}
                      onClick={() => pick(id)}
                      className={cx('chip tap min-w-0 flex-1 justify-start gap-2 px-3', !inGame && 'opacity-45')}
                    >
                      <PlayerToken name={player.name} color={player.color} />
                      <span className="truncate">{player.name}</span>
                    </button>
                    {seats.length > 1 ? (
                      <>
                        <Button
                          size="sm"
                          variant="quiet"
                          disabled={index === 0}
                          aria-label={`Move ${player.name} up a seat`}
                          onClick={() => move(id, -1)}
                        >
                          &#8593;
                        </Button>
                        <Button
                          size="sm"
                          variant="quiet"
                          disabled={index === seats.length - 1}
                          aria-label={`Move ${player.name} down a seat`}
                          onClick={() => move(id, 1)}
                        >
                          &#8595;
                        </Button>
                      </>
                    ) : null}
                  </div>
                )
              })}
            </div>
            <p className="text-xs text-muted">Seat order is the dealing order. Tap a name to sit them out.</p>
          </>
        )}
      </div>

      {usesTeams ? <TeamSetup state={state} seats={seats} teams={teams} onChange={setTeamDraft} /> : null}

      <Button
        variant="primary"
        disabled={!ready}
        onClick={() => {
          dispatch(startGame(state, template, participants, config))
          onStarted?.()
        }}
      >
        Start {template.title}
      </Button>
      {!ready ? (
        <p className="text-sm text-crimson">
          {participants.length < needs
            ? needs > 1
              ? `This game needs at least ${needs} players.`
              : 'Add at least one player.'
            : teamProblem}
        </p>
      ) : null}
    </div>
  )
}

/** The control for one declared option, so the form stays driven by the template. */
function OptionControl({
  option,
  value,
  onChange,
}: {
  option: TemplateOption
  value: unknown
  onChange: (key: string, value: unknown) => void
}) {
  if (option.kind === 'select') {
    return (
      <Select value={String(value ?? option.default)} onChange={(event) => onChange(option.key, event.target.value)}>
        {option.choices.map((choice) => (
          <option key={choice.value} value={choice.value}>
            {choice.label}
          </option>
        ))}
      </Select>
    )
  }
  if (option.kind === 'toggle') {
    const on = value !== false
    return (
      <button
        type="button"
        aria-pressed={on}
        onClick={() => onChange(option.key, !on)}
        className={cx('field flex items-center justify-between', on && 'bg-accent text-accent-ink')}
      >
        <span>{on ? 'On' : 'Off'}</span>
        <span aria-hidden="true">{on ? '\u2713' : '\u2014'}</span>
      </button>
    )
  }
  const numOption = option.kind === 'number' ? option : null
  return (
    <TextInput
      inputMode={numOption ? 'numeric' : undefined}
      value={String(value ?? option.default)}
      onChange={(event) => onChange(option.key, event.target.value)}
      onBlur={
        numOption
          ? (event) => {
              // The stepper clamps; free typing does not. Coerce and clamp on
              // blur so the config that reaches GAME_STARTED carries the types
              // the Go decoder expects ('8' would be refused as a whole event)
              // and no out-of-range value the engine has to re-validate. Blur
              // fires before the save click, so the stored config is never raw.
              const parsed = Number(event.target.value.trim())
              if (!Number.isFinite(parsed)) {
                onChange(option.key, numOption.default)
                return
              }
              const min = numOption.min ?? Number.MIN_SAFE_INTEGER
              const max = numOption.max ?? Number.MAX_SAFE_INTEGER
              onChange(option.key, Math.min(max, Math.max(min, Math.trunc(parsed))))
            }
          : undefined
      }
    />
  )
}
