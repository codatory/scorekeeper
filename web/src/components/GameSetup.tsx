import { useMemo, useState } from 'react'
import { Engines, RoomState } from '../domain/types'
import { TEMPLATES, configDefaults, templateById } from '../templates'
import { cardProgression, parseOhHellConfig, roundCount } from '../domain/ohhell'
import { startGame, type Action } from '../state/actions'
import { Button, Field, PlayerToken, Select, TextInput } from './ui'
import { cx } from '../lib/cx'

const ENGINE_LABEL: Record<string, string> = {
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
  const seated = state.player_order.filter((id) => state.roster[id]?.active !== false)
  const [templateId, setTemplateId] = useState(TEMPLATES[0].id)
  // Stored as an exclusion set so a player added while this form is open is
  // seated by default rather than silently left out.
  const [out, setOut] = useState<string[]>([])
  const participants = seated.filter((id) => !out.includes(id))
  const template = templateById(templateId) ?? TEMPLATES[0]
  const [config, setConfig] = useState<Record<string, unknown>>(() => configDefaults(template, participants.length))

  const preview = useMemo(() => {
    if (template.engine !== Engines.BidAndTrick) return null
    const parsed = parseOhHellConfig(config)
    const rounds = roundCount(parsed)
    const cards = cardProgression(parsed)
    return `${rounds} round${rounds === 1 ? '' : 's'} · ${cards[0] ?? 0} to ${Math.max(...cards, 0)} cards`
  }, [template.engine, config])

  const needs = template.engine === Engines.BidAndTrick ? 2 : 1
  const ready = participants.length >= needs

  const pick = (id: string) =>
    setOut((current) => (current.includes(id) ? current.filter((x) => x !== id) : [...current, id]))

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
                setConfig(configDefaults(option, participants.length))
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
              {option.kind === 'select' ? (
                <Select
                  value={String(config[option.key] ?? option.default)}
                  onChange={(event) => setConfig({ ...config, [option.key]: event.target.value })}
                >
                  {option.choices.map((choice) => (
                    <option key={choice.value} value={choice.value}>
                      {choice.label}
                    </option>
                  ))}
                </Select>
              ) : option.kind === 'toggle' ? (
                <button
                  type="button"
                  aria-pressed={config[option.key] !== false}
                  onClick={() => setConfig({ ...config, [option.key]: !(config[option.key] ?? option.default) })}
                  className={cx('field flex items-center justify-between', config[option.key] !== false && 'bg-accent text-accent-ink')}
                >
                  <span>{config[option.key] !== false ? 'On' : 'Off'}</span>
                  <span aria-hidden="true">{config[option.key] !== false ? '\u2713' : '\u2014'}</span>
                </button>
              ) : (
                <TextInput
                  inputMode={option.kind === 'number' ? 'numeric' : undefined}
                  value={String(config[option.key] ?? option.default)}
                  onChange={(event) => setConfig({ ...config, [option.key]: event.target.value })}
                />
              )}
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
          <div className="flex flex-wrap gap-2">
            {seated.map((id) => {
              const player = state.roster[id]
              const inGame = !out.includes(id)
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={inGame}
                  onClick={() => pick(id)}
                  className={cx('chip tap gap-2 px-3', !inGame && 'opacity-45')}
                >
                  <PlayerToken name={player.name} color={player.color} />
                  {player.name}
                </button>
              )
            })}
          </div>
        )}
      </div>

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
          {needs === 2 ? 'A wagering game needs at least two players.' : 'Add at least one player.'}
        </p>
      ) : null}
    </div>
  )
}
