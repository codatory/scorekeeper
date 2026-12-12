import { describe, expect, it } from 'vitest'

import type { GamePreset } from '../../domain/types'
import { PRESET_FILE_VERSION, parsePresetFile, presetFileJson, presetFileProblem } from '../presetFile'

const GOLF: GamePreset = {
  name: 'Golf',
  engine: 'round_ledger',
  config: { scoring_mode: 'round_ledger', win_condition: 'lowest', round_count: 9 },
}

function file(presets: unknown[], version: number = PRESET_FILE_VERSION): string {
  return JSON.stringify({ version, presets })
}

describe('preset files', () => {
  it('round-trips through export and import', () => {
    const text = presetFileJson([GOLF])
    expect(presetFileProblem(text)).toBeNull()
    expect(parsePresetFile(text)).toEqual([GOLF])
  })

  it('refuses anything that is not a preset file', () => {
    expect(presetFileProblem('not json')).toMatch(/not JSON/)
    expect(presetFileProblem('[]')).toMatch(/JSON object/)
    expect(presetFileProblem(file([GOLF], 2))).toMatch(/version/)
    expect(presetFileProblem(JSON.stringify({ version: 1 }))).toMatch(/presets/)
    expect(presetFileProblem(file([]))).toMatch(/no presets/)
  })

  it('refuses a name the reducer would refuse', () => {
    expect(presetFileProblem(file([{ ...GOLF, name: '' }]))).toMatch(/needs a name/)
    expect(presetFileProblem(file([{ ...GOLF, name: 'house:golf' }]))).toMatch(/not a usable preset name/)
    expect(presetFileProblem(file([{ ...GOLF, name: '__proto__' }]))).toMatch(/not a usable preset name/)
    expect(presetFileProblem(file([{ ...GOLF, name: 'constructor' }]))).toMatch(/not a usable preset name/)
    // The reducer's own list, not Object.prototype's own keys: 'prototype' is
    // forbidden by the reducer but is not an own property of Object.prototype.
    expect(presetFileProblem(file([{ ...GOLF, name: 'prototype' }]))).toMatch(/not a usable preset name/)
  })

  it('refuses a duplicate, an unknown engine and a config that is not an object', () => {
    expect(presetFileProblem(file([GOLF, GOLF]))).toMatch(/twice/)
    expect(presetFileProblem(file([{ ...GOLF, engine: 'nonsense' }]))).toMatch(/unknown engine/)
    expect(presetFileProblem(file([{ ...GOLF, config: 5 }]))).toMatch(/config object/)
    expect(presetFileProblem(file([{ ...GOLF, config: [] }]))).toMatch(/config object/)
  })

  it('refuses a file past the room cap', () => {
    const many = Array.from({ length: 51 }, (_, n) => ({ ...GOLF, name: `p${n}` }))
    expect(presetFileProblem(file(many))).toMatch(/at most 50/)
  })
})
