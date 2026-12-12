// The element registry.
//
// An element is one unit of game behaviour with a setup face (the options it
// contributes and the defaults it pins) and a rule face (the derived selectors
// and widgets its module exports). A template is a composition of elements, so
// adding a game means declaring data, not writing a screen.
//
// Dependency direction is fixed: templates -> elements -> domain. An element
// never imports the catalog or the action builders at runtime, which is what
// keeps this graph acyclic; `Element` is imported as a type by the modules below
// and erased at compile time.

import { Phases, type ActiveGame, type EngineKind, type RoundPhase } from '../domain/types'
import { categories } from './categories'
import { cribbage } from './cribbage'
import { dealer } from './dealer'
import { elimination } from './elimination'
import { bank } from './bank'
import { euchre } from './euchre'
import { formula, zeroBid } from './formula'
import { hook } from './hook'
import { moon } from './moon'
import type { TemplateOption } from './options'
import { progression } from './progression'
import { rounds } from './rounds'
import { teams } from './teams'
import { timer } from './timer'
import { tracks } from './tracks'
import { upperBonus } from './upperBonus'
import { wagering } from './wagering'
import { win } from './win'

export interface Element {
  id: string
  /** Options contributed when a template use does not spell them out. */
  options?: readonly TemplateOption[]
  /** Player-count-aware defaults, validated against the declared options. */
  defaultsFor?(playerCount: number): Record<string, unknown>
  /** Fewest seats this element can run with. */
  minPlayers?: number
  /** The round phase a new game opens in; scoring unless an element says otherwise. */
  initialPhase?: RoundPhase
  /** One line of setup preview, e.g. the wagering round and card summary. */
  preview?(config: Record<string, unknown>, playerCount: number): string | null
  /**
   * Why this element cannot run with these settings, in plain language. The
   * setup screen shows it and disables Start; nothing is coerced.
   */
  setupProblem?(config: Record<string, unknown>, playerCount: number): string | null
  /**
   * Per-player final scores, in seating order. Only the scoring element for an
   * engine has one; the win and elimination elements decide who those scores
   * crown, so no engine repeats the podium logic.
   */
  scores?(game: ActiveGame): Record<string, number>
}

export interface ElementUse {
  id: string
  /**
   * The exact options this template wants from the element. Omit to take the
   * element's own list; `[]` composes the rule without showing any of its
   * options (a category tally still needs a leader, but has no win condition to
   * choose). Bounds and defaults are per-game, so templates pass the builders.
   */
  options?: readonly TemplateOption[]
  /** Config values this template pins, validated exactly like defaultsFor. */
  defaults?: Record<string, unknown>
  /**
   * Structural config that is not a form field -- the track a game counts, for
   * instance. Kept apart from `defaults` so the typo guard on option keys stays
   * strict: a pin is deliberate plumbing, not a mistyped option.
   */
  pins?: Record<string, unknown>
}

export const ELEMENTS: readonly Element[] = [
  rounds,
  tracks,
  categories,
  bank,
  cribbage,
  wagering,
  progression,
  formula,
  zeroBid,
  hook,
  dealer,
  teams,
  euchre,
  timer,
  win,
  elimination,
  moon,
  upperBonus,
]

const BY_ID = new Map(ELEMENTS.map((element) => [element.id, element]))

export function elementById(id: string): Element | undefined {
  return BY_ID.get(id)
}

/** The flattened setup form a composition declares, in composition order. */
export function composeOptions(uses: readonly ElementUse[]): TemplateOption[] {
  const out: TemplateOption[] = []
  for (const use of uses) {
    const element = BY_ID.get(use.id)
    if (!element) continue
    for (const option of use.options ?? element.options ?? []) out.push(option)
  }
  return out
}

/**
 * A default only counts when the composition actually declares the option;
 * otherwise a typo would inject a key no element was written to read. The
 * declared kind and bounds are enforced here too: overrides arrive as
 * Record<string, unknown> and nothing else checks them, so a malformed one
 * ({ max_cards: '8' } or { max_cards: 99 }) must not corrupt setup.
 */
function applyOverrides(
  base: Record<string, unknown>,
  optionsByKey: Map<string, TemplateOption>,
  overrides: Record<string, unknown>,
): void {
  for (const [key, value] of Object.entries(overrides)) {
    const option = optionsByKey.get(key)
    if (!option || !Object.hasOwn(base, key)) continue
    if (option.kind === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value)) continue
      const min = option.min ?? Number.MIN_SAFE_INTEGER
      const max = option.max ?? Number.MAX_SAFE_INTEGER
      base[key] = Math.min(max, Math.max(min, Math.trunc(value)))
    } else if (option.kind === 'select') {
      if (option.choices.some((choice) => choice.value === value)) base[key] = value
    } else if (option.kind === 'toggle') {
      if (typeof value === 'boolean') base[key] = value
    } else if (typeof value === 'string') {
      base[key] = value
    }
  }
}

/** The config object a new GAME_STARTED carries for a composition. */
export function composeDefaults(
  uses: readonly ElementUse[],
  options: readonly TemplateOption[],
  playerCount: number,
): Record<string, unknown> {
  const base: Record<string, unknown> = {}
  for (const option of options) base[option.key] = option.default
  const optionsByKey = new Map(options.map((option) => [option.key, option]))
  for (const use of uses) {
    const element = BY_ID.get(use.id)
    if (!element) continue
    applyOverrides(base, optionsByKey, element.defaultsFor?.(playerCount) ?? {})
    applyOverrides(base, optionsByKey, use.defaults ?? {})
    if (use.pins) Object.assign(base, use.pins)
  }
  return base
}

/** The largest seat minimum any composed element declares; a solo game needs 1. */
export function minPlayersFor(uses: readonly ElementUse[]): number {
  let needs = 1
  for (const use of uses) {
    const element = BY_ID.get(use.id)
    if (element?.minPlayers !== undefined) needs = Math.max(needs, element.minPlayers)
  }
  return needs
}

/** Whether a composition includes an element, by id. */
export function hasElement(uses: readonly ElementUse[], id: string): boolean {
  return uses.some((use) => use.id === id)
}

/** The first element's objection to these settings, or null when none objects. */
export function compositionProblem(
  uses: readonly ElementUse[],
  config: Record<string, unknown>,
  playerCount: number,
): string | null {
  for (const use of uses) {
    const problem = BY_ID.get(use.id)?.setupProblem?.(config, playerCount)
    if (problem) return problem
  }
  return null
}

/** The phase a new game opens in: the first composed element that declares one. */
export function initialPhaseFor(uses: readonly ElementUse[]): RoundPhase {
  for (const use of uses) {
    const phase = BY_ID.get(use.id)?.initialPhase
    if (phase !== undefined) return phase
  }
  return Phases.Scoring
}

/** The first preview any composed element offers, or null when none does. */
export function previewFor(
  uses: readonly ElementUse[],
  config: Record<string, unknown>,
  playerCount: number,
): string | null {
  for (const use of uses) {
    const preview = BY_ID.get(use.id)?.preview?.(config, playerCount)
    if (preview != null) return preview
  }
  return null
}

/**
 * The element that owns the score writes for an engine. This stays keyed by the
 * canonical engine, not by the composition: the reducer routes writes by engine
 * in both languages, so a template cannot redirect where a number lands.
 */
export const ENGINE_SCORING: Record<EngineKind, string> = {
  round_ledger: 'rounds',
  freeform: 'rounds',
  bid_and_trick: 'wagering',
  live_counter: 'tracks',
  category_tally: 'categories',
  bank: 'bank',
}

/**
 * What a game gets when its template_id is not in this build's catalog -- an
 * older precached shell, or a snapshot written by a newer one. The rules must
 * still resolve from canonical state alone, so each engine names the elements
 * its behaviour has always depended on.
 */
export const ENGINE_DEFAULTS: Record<EngineKind, readonly ElementUse[]> = {
  round_ledger: [{ id: 'rounds' }, { id: 'win', options: [] }],
  freeform: [{ id: 'rounds' }, { id: 'win', options: [] }],
  bid_and_trick: [
    { id: 'wagering' },
    { id: 'progression' },
    { id: 'formula' },
    { id: 'hook' },
    { id: 'zero_bid' },
    { id: 'dealer' },
    { id: 'win', options: [] },
  ],
  live_counter: [{ id: 'tracks' }, { id: 'elimination' }, { id: 'win', options: [] }],
  category_tally: [{ id: 'categories' }, { id: 'win', options: [] }],
  bank: [{ id: 'bank' }, { id: 'dealer' }, { id: 'win', options: [] }],
}
