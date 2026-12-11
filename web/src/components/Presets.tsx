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
import { deletePreset, savePreset, startGame, type Action } from '../state/actions'
import { downloadPresetFile, parsePresetFile, presetFileProblem } from '../lib/presetFile'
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
  const fileInput = useRef<HTMLInputElement>(null)

  const start = (preset: GamePreset) => {
    dispatch(startGame(state, genericTemplate(preset.config), participants, preset.config))
    onStarted?.()
  }

  const doImport = () => {
    const reason = presetFileProblem(text)
    setProblem(reason)
    if (reason) return
    for (const preset of parsePresetFile(text)) {
      dispatch(savePreset(preset.name, preset.engine, preset.config))
    }
    setImporting(false)
    setText('')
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
          {saved.map((preset) => (
            <span key={preset.name} className="chip gap-1 px-1">
              <button type="button" className="tap px-2" onClick={() => start(preset)}>
                {preset.name}
              </button>
              <Button
                size="sm"
                variant="quiet"
                aria-label={`Delete ${preset.name}`}
                onClick={() => dispatch(deletePreset(preset.name))}
              >
                &#215;
              </Button>
            </span>
          ))}
        </div>
      )}

      <div>
        <h4 className="mb-1 text-sm font-medium text-muted">Starter games</h4>
        <div className="flex flex-wrap gap-2">
          {STARTER_PRESETS.map((preset) => (
            <button key={preset.name} type="button" className="chip tap px-3" onClick={() => start(preset)}>
              {preset.name}
            </button>
          ))}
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
                if (!file) return
                void file.text().then((content) => {
                  setText(content)
                  setProblem(presetFileProblem(content))
                })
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
