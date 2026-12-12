import { useMemo, useState } from 'react'
import { Engines, RoomState, type EngineKind, type Team } from '../domain/types'
import { forbiddenKey } from '../domain/reduce'
import { TEMPLATES, configDefaults, genericTemplate, templateById } from '../templates'
import { compositionProblem, hasElement, minPlayersFor, previewFor } from '../elements'
import { GENERIC_ID, GENERIC_TOGGLE_KEYS, genericConfig, genericProblem, scoringModeOf } from '../elements/generic'
import { defaultTeams, fillTeams, teamSetupProblem } from '../elements/teams'
import { savePreset, startGame, type Action } from '../state/actions'
import { Button, Field, PlayerToken } from './ui'
import { GenericToggles } from './GenericSetup'
import { OptionControl } from './OptionControl'
import { Presets } from './Presets'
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
  [Engines.Bank]: 'Bank',
}

/**
 * The raw form state a configurable game starts from. `genericConfig` sanitizes
 * it into what gets stored: a key that does not apply is absent, not false.
 */
const GENERIC_DEFAULTS: Record<string, unknown> = {
  scoring_mode: 'round_ledger',
  game_title: 'Custom game',
  win_condition: 'highest',
  target_score: 500,
  end_threshold: false,
  game_over_at: 100,
  dealer_rotation: false,
  teams_enabled: false,
  elimination: false,
  shoot_the_moon: false,
  bonus_above_63: false,
  round_count: 0,
  round_labels: '',
  delta_entry: true,
  categories: 'food,eggs,birds,end_round',
  ages: 3,
  starting_life: 20,
  quick_deltas: '-10,-5,-3,-1,1,5',
  floor: 0,
  boss_pool: false,
  boss_name: 'Boss',
  death_threshold: 0,
  death_direction: 'at_or_below',
  thresholds: '',
  all_eliminated: 'most_life',
  queen_of_spades: 13,
  eliminate_at: 100,
  eliminate_direction: 'at_or_above',
  bank_mode: 'poker',
  small_blind: 5,
  big_blind: 10,
  ante: 0,
  denominations: '1,5,25,100',
  allow_negative: false,
  starting_stack: 100,
  timer_enabled: false,
  chess_clock: false,
  turn_seconds: 300,
  increment_seconds: 0,
  round_seconds: 0,
}

/**
 * Starting a game is entirely data-driven: the template declares its options and
 * this form renders them, so adding a game never means adding a screen. The
 * configurable game is the same mechanism with its composition computed from the
 * toggles rather than declared up front.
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
  const seated = useMemo(
    () => state.player_order.filter((id) => state.roster[id] && state.roster[id].active !== false),
    [state.player_order, state.roster],
  )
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
  const participants = useMemo(() => seats.filter((id) => !out.includes(id)), [seats, out])
  const baseTemplate = templateById(templateId) ?? TEMPLATES[0]
  const isGeneric = baseTemplate.id === GENERIC_ID
  // Only the edits are state. Everything else follows the template and the seat
  // count, so a late arrival changes the hand size under an option nobody touched.
  const [edits, setEdits] = useState<Record<string, unknown>>({})
  // A team game's partnerships are setup state too. Null means "the default
  // across-the-table split for whoever is seated", so a late arrival or a seat
  // move re-splits until the host actually edits a team.
  const [teamDraft, setTeamDraft] = useState<Team[] | null>(null)
  const raw = useMemo(() => ({ ...GENERIC_DEFAULTS, ...edits }), [edits])
  const usesTeams = isGeneric
    ? raw.teams_enabled === true && scoringModeOf(raw) !== 'live_counter' && scoringModeOf(raw) !== 'bank'
    : hasElement(baseTemplate.elements, 'teams')
  // The draft keeps every seated player's membership; only the config handed to
  // the game is filtered to the participants. Filtering the draft itself would
  // permanently drop a player who sat out and was then re-seated.
  const draft = useMemo(() => fillTeams(teamDraft ?? defaultTeams(seats), seats), [teamDraft, seats])
  const teams = useMemo(
    () => draft.map((team) => ({ ...team, members: team.members.filter((id) => participants.includes(id)) })),
    [draft, participants],
  )
  const config = useMemo(() => {
    if (isGeneric) return genericConfig({ ...raw, teams })
    const base: Record<string, unknown> = { ...configDefaults(baseTemplate, participants.length), ...edits }
    if (usesTeams) base.teams = teams
    return base
  }, [isGeneric, raw, teams, baseTemplate, participants.length, edits, usesTeams])
  const template = isGeneric ? genericTemplate(config) : baseTemplate
  const setOption = (key: string, value: unknown) => setEdits((current) => ({ ...current, [key]: value }))

  // Both the preview and the seat minimum come from the composition, so a new
  // game never needs a branch in this form.
  const preview = useMemo(
    () => previewFor(template.elements, config, participants.length),
    [template, config, participants.length],
  )

  const needs = minPlayersFor(template.elements)
  const teamProblem = usesTeams ? teamSetupProblem(teams, participants) : null
  const setupProblem = isGeneric
    ? genericProblem(raw, participants.length, teams)
    : compositionProblem(template.elements, config, participants.length)
  const ready = participants.length >= needs && teamProblem === null && setupProblem === null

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

  const seatReason =
    needs > 1 ? `This game needs at least ${needs} players.` : 'Add at least one player.'
  const reason = participants.length < needs ? seatReason : (setupProblem ?? teamProblem)
  // The reducer refuses a preset name carrying ':' or naming an Object.prototype
  // member, and the import path enforces exactly that set. Saving must not offer
  // a name the room will then reject.
  const presetName = template.title
  const presetNameOk = presetName.trim() !== '' && !forbiddenKey(presetName)

  return (
    <div className="flex flex-col gap-4">
      <Presets state={state} participants={participants} dispatch={dispatch} onStarted={onStarted} />

      <div className="grid gap-2 sm:grid-cols-2">
        {TEMPLATES.map((option) => {
          const selected = option.id === templateId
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
              className={cx('card p-3 text-left transition', selected && 'leader-ring')}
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
        {isGeneric ? <GenericToggles raw={raw} setOption={setOption} /> : null}
        <div className="grid gap-3 sm:grid-cols-2">
          {template.options
            // A composed element can declare a key the toggles already render
            // (upper_bonus does); two controls for one setting is a trap.
            .filter((option) => !GENERIC_TOGGLE_KEYS.includes(option.key))
            .map((option) => (
              <Field key={option.key} label={option.label} hint={option.hint}>
                <OptionControl option={option} value={config[option.key]} onChange={setOption} />
              </Field>
            ))}
        </div>
        {preview ? <p className="text-sm text-muted">{preview}</p> : null}
        {isGeneric ? (
          <Button
            size="sm"
            disabled={!presetNameOk || !ready}
            onClick={() => {
              // The membership is tonight's, not the preset's: a reusable game
              // keeps the "play in teams" toggle but not who sat where.
              const { teams: _tonight, ...reusable } = config
              dispatch(savePreset(presetName, template.engine, reusable))
            }}
          >
            Save as template
          </Button>
        ) : null}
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

      {usesTeams ? (
        <TeamSetup state={state} seats={seats} participants={participants} teams={draft} onChange={setTeamDraft} />
      ) : null}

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
      {!ready ? <p className="text-sm text-crimson">{reason}</p> : null}
    </div>
  )
}
