// Saved presets and the starter pack: the create screen's shortcut shelf.
//
// A room preset is canonical state, so every phone at the table sees the same
// list and a preset saved on the host's phone is playable on everyone's. The
// starter pack is build data -- the same configurations, available to any table
// without importing anything.

import { useRef, useState } from 'react'
import type { GamePreset, RoomState } from '../domain/types'
import { genericTemplate } from '../templates'
import { STARTER_PRESETS } from '../templates/presets'
import { minPlayersFor, hasElement } from '../elements'
import { genericConfig, genericProblem } from '../elements/generic'
import { teamsOf } from '../elements/teams'
import { deletePreset, savePreset, startGame, type Action } from '../state/actions'
import { MAX_PRESETS, downloadPresetFile, parsePresetFile, presetFileProblem } from '../lib/presetFile'
import { Button, Modal } from './ui'

export function Presets({
  state,
  participants,
  dispatch,
  onStarted,
}: {
  state: RoomState
  participants: string[]
  dispatch: (action: Action) => void
  onStarted?: () => void
}) {
  const saved = Object.values(state.presets)
  const [importing, setImporting] = useState(false)
  const [text, setText] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  // The shelf applies the same readiness checks as the main Start button: a
  // starter or an imported file must not launch a game its own validator refuses.
  // The config is sanitized first, exactly as the setup form's is, so a foreign
  // file cannot put an unsanitized key into canonical state.
  const presetConfig = (preset: GamePreset) => genericConfig(preset.config)

  const presetProblem = (preset: GamePreset): string | null => {
    const config = presetConfig(preset)
    const template = genericTemplate(config)
    const needs = minPlayersFor(template.elements)
    if (participants.length < needs) {
      return needs > 1 ? `${preset.name} needs at least ${needs} players.` : `${preset.name} needs a player.`
    }
    const problem = genericProblem(config, participants.length)
    if (problem) return problem
    if (hasElement(template.elements, 'teams')) {
      const teams = teamsOf(config)
      const covered = new Set(teams.flatMap((team) => team.members))
      if (teams.length < 2 || participants.some((id) => !covered.has(id))) {
        return `${preset.name} is a team game: seat its partnerships before starting.`
      }
    }
    return null
  }

  const start = (preset: GamePreset) => {
    if (presetProblem(preset)) return
    const config = presetConfig(preset)
    dispatch(startGame(state, genericTemplate(config), participants, config))
    onStarted?.()
  }

  const doImport = () => {
    const reason = presetFileProblem(text)
    if (reason) {
      setProblem(reason)
      return
    }
    const incoming = parsePresetFile(text)
    // The reducer refuses an upsert once the room holds MAX_PRESETS, so the file
    // check alone is not enough: importing into a room that already has presets
    // would throw part-way and drop the tail -- the half-applied import this
    // module promises cannot happen. Replacing an existing name adds nothing.
    const existing = Object.keys(state.presets)
    const fresh = incoming.filter((preset) => !existing.includes(preset.name))
    if (existing.length + fresh.length > MAX_PRESETS) {
      setProblem(
        `This room already holds ${existing.length} presets; ${fresh.length} new ones would pass the ${MAX_PRESETS} limit. Delete some first.`,
      )
      return
    }
    setProblem(null)
    for (const preset of incoming) {
      dispatch(savePreset(preset.name, preset.engine, preset.config))
    }
    setImporting(false)
    setText('')
  }

  const readFile = async (file: File) => {
    try {
      const content = await file.text()
      setText(content)
      setProblem(presetFileProblem(content))
    } catch {
      setProblem('That file could not be read. Paste its contents instead.')
    }
  }

  return (
    <div className="card flex flex-col gap-3 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="display text-lg">Presets</h3>
        <Button size="sm" className="ml-auto" disabled={saved.length === 0} onClick={() => downloadPresetFile(saved)}>
          Export
        </Button>
        <Button size="sm" onClick={() => setImporting(true)}>
          Import
        </Button>
      </div>

      {saved.length === 0 ? (
        <p className="text-sm text-muted">
          Nothing saved in this room yet. Build a game below and save it, or import a preset file.
        </p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {saved.map((preset) => {
            const blocked = presetProblem(preset)
            return (
              <span key={preset.name} className="chip gap-1 px-1">
                <button
                  type="button"
                  className="tap px-2"
                  disabled={blocked !== null}
                  title={blocked ?? undefined}
                  aria-label={blocked ? `${preset.name}: ${blocked}` : preset.name}
                  onClick={() => start(preset)}
                >
                  {preset.name}
                </button>
                <Button
                  size="sm"
                  variant="quiet"
                  aria-label={
                    confirmDelete === preset.name ? `Confirm deleting ${preset.name}` : `Delete ${preset.name}`
                  }
                  onClick={() => {
                    // Deleting is structural (no undo) and applies to every phone
                    // at the table, so a single small x asks twice.
                    if (confirmDelete !== preset.name) {
                      setConfirmDelete(preset.name)
                      return
                    }
                    setConfirmDelete(null)
                    dispatch(deletePreset(preset.name))
                  }}
                >
                  {confirmDelete === preset.name ? 'sure?' : '\u00d7'}
                </Button>
              </span>
            )
          })}
        </div>
      )}

      <div>
        <h4 className="mb-1 text-sm font-medium text-muted">Starter games</h4>
        <div className="flex flex-wrap gap-2">
          {STARTER_PRESETS.map((preset) => {
            const blocked = presetProblem(preset)
            return (
              <button
                key={preset.name}
                type="button"
                className="chip tap px-3"
                disabled={blocked !== null}
                title={blocked ?? undefined}
                aria-label={blocked ? `${preset.name}: ${blocked}` : preset.name}
                onClick={() => start(preset)}
              >
                {preset.name}
              </button>
            )
          })}
        </div>
      </div>

      {importing ? (
        <Modal
          title="Import presets"
          onClose={() => setImporting(false)}
          footer={
            <>
              <Button className="flex-1" onClick={() => setImporting(false)}>
                Cancel
              </Button>
              <Button variant="primary" className="flex-1" onClick={doImport}>
                Import
              </Button>
            </>
          }
        >
          <div className="flex flex-col gap-2">
            <Button size="sm" onClick={() => fileInput.current?.click()}>
              Choose a file
            </Button>
            <input
              ref={fileInput}
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0]
                // Reset so choosing the same file twice still fires onChange.
                event.target.value = ''
                if (file) void readFile(file)
              }}
            />
            <textarea
              className="field num min-h-40 w-full text-xs"
              aria-label="Preset file JSON"
              placeholder='{"version":1,"presets":[…]}'
              value={text}
              onChange={(event) => {
                setText(event.target.value)
                setProblem(null)
              }}
            />
            {problem ? <p className="text-sm text-crimson">{problem}</p> : null}
          </div>
        </Modal>
      ) : null}
    </div>
  )
}
