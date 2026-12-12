// Preset export and import: the file that moves house rules between nights.
//
// Presets live in room state and evaporate with the room, so a night that wants
// them again imports the file. The format is deliberately plain JSON with a
// version, and import validates the whole file before any of it is dispatched --
// a half-applied import would leave the table arguing about which rules are in.

import type { EngineKind, GamePreset } from '../domain/types'
import { Engines } from '../domain/types'
import { forbiddenKey } from '../domain/reduce'

export const PRESET_FILE_VERSION = 1

/** The same cap the reducer enforces, so an oversized file is refused here. */
export const MAX_PRESETS = 50

export interface PresetFile {
  version: number
  presets: GamePreset[]
}

export function presetFileJson(presets: GamePreset[]): string {
  return JSON.stringify({ version: PRESET_FILE_VERSION, presets } satisfies PresetFile, null, 2)
}

/**
 * Why this file cannot be imported, or null when it can. The name rules mirror
 * the reducer's `forbiddenKey`: a preset name is a map key and an LWW path
 * component. The list is the reducer's own, not Object.prototype's own keys --
 * those differ in both directions (`prototype` is forbidden by the reducer but
 * is not an own property; `__defineGetter__` is the reverse).
 */
export function presetFileProblem(text: string): string | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return 'That is not JSON. Paste the contents of a preset file.'
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return 'A preset file is a JSON object.'
  const file = parsed as Record<string, unknown>
  if (file.version !== PRESET_FILE_VERSION) return `Unsupported preset file version ${String(file.version)}.`
  if (!Array.isArray(file.presets)) return 'A preset file needs a "presets" array.'
  if (file.presets.length === 0) return 'That file has no presets in it.'
  if (file.presets.length > MAX_PRESETS) return `A room holds at most ${MAX_PRESETS} presets.`
  const names = new Set<string>()
  for (const entry of file.presets) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return 'Every preset must be an object.'
    const preset = entry as Record<string, unknown>
    const name = preset.name
    if (typeof name !== 'string' || name.trim() === '') return 'Every preset needs a name.'
    if (forbiddenKey(name)) return `"${name}" is not a usable preset name.`
    if (names.has(name)) return `"${name}" appears twice in the file.`
    names.add(name)
    if (typeof preset.engine !== 'string' || !Object.values(Engines).includes(preset.engine as EngineKind)) {
      return `"${name}" has an unknown engine.`
    }
    if (!preset.config || typeof preset.config !== 'object' || Array.isArray(preset.config)) {
      return `"${name}" needs a config object.`
    }
  }
  return null
}

/** The presets a validated file carries. Refuses unvalidated input outright. */
export function parsePresetFile(text: string): GamePreset[] {
  const problem = presetFileProblem(text)
  if (problem) throw new Error(problem)
  const file = JSON.parse(text) as PresetFile
  return file.presets.map((preset) => ({
    name: preset.name,
    engine: preset.engine,
    config: preset.config,
  }))
}

/** A file download, the one way: a Blob and a click, revoked afterwards. */
export function downloadPresetFile(presets: GamePreset[], filename = 'scorekeeper-presets.json'): void {
  const blob = new Blob([presetFileJson(presets)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  // Attached before the click: some mobile browsers ignore a detached anchor.
  // Revoked in a finally so a click that throws does not leak the object URL.
  document.body.appendChild(anchor)
  try {
    anchor.click()
  } finally {
    anchor.remove()
    URL.revokeObjectURL(url)
  }
}
