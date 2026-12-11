// The euchre element: the point values a partnership can score in one hand.
//
// Euchre is a round ledger with partnerships -- the trick taking happens at the
// table, and the sheet records what the hand was worth. So this element owns the
// scoring preset and the quick jumps the entry sheet offers, and the rounds
// element owns the grid. Nothing here is canonical state.
//
// A march (all five tricks) is 2, a loner march is 4, taking three or four is 1,
// and being euchred -- failing to take three after making trump -- gives the
// defenders 2. The defenders' 2 is the same jump on their own cell, which is why
// the sheet offers one list of values rather than a per-side form.

import { pick } from './config'
import type { Element } from './index'
import { selectOption, type TemplateOption } from './options'

export const EUCHRE_PRESETS = [
  { value: 'standard', label: 'Standard: 1, march 2, loner 4, euchred 2' },
  { value: 'loner_two', label: 'House rule: a loner march counts 2' },
] as const

export type EuchreScoring = (typeof EUCHRE_PRESETS)[number]['value']

const PRESETS: readonly EuchreScoring[] = EUCHRE_PRESETS.map((preset) => preset.value)

export function euchreScoringOf(config: Record<string, unknown>): EuchreScoring {
  return pick(config.euchre_scoring, PRESETS, 'standard')
}

/** The point values one hand can be worth, ascending and deduped. */
export function euchreJumps(config: Record<string, unknown>): number[] {
  const loner = euchreScoringOf(config) === 'loner_two' ? 2 : 4
  return [...new Set([1, 2, loner])].sort((a, b) => a - b)
}

export function euchreScoringOption(): TemplateOption {
  return selectOption('euchre_scoring', 'Hand scoring', 'standard', EUCHRE_PRESETS)
}

export const euchre: Element = { id: 'euchre', options: [euchreScoringOption()] }
