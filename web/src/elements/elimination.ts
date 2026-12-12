// The elimination element: what "out" means, and what an all-out table credits.
//
// These constants used to sit in domain/types.ts beside the canonical mirror,
// but no part of them is canonical state or exists in Go: they are the Commander
// lethality rule, derived here so a view and the evening ledger agree.
//
// The thresholds are parameters, not constants: a game that declares nothing
// keeps life-at-zero and poison-at-ten, and any other counter names its own
// (`death_threshold`, `death_direction`, `thresholds`). Commander damage is
// tracked as a counter but is deliberately NOT a lethality check here -- the
// 21-damage rule is per-source (each opponent's commander separately), which the
// single `commander` track cannot express. Enforcing it needs a per-source track
// first; until then a player at 21 commander damage is not badged out.

import type { ActiveGame } from '../domain/types'
import { numberOf, pick } from './config'
import type { Element } from './index'
import { numberOption, selectOption, textOption, type TemplateOption } from './options'
import { LIFE_TRACK, POISON_TRACK, bossSeatOf, liveCounterView, primaryTrackOf, trackValue, type CounterRow } from './tracks'

export const POISON_LETHAL = 10

export type ThresholdDirection = 'at_or_below' | 'at_or_above'

const DIRECTIONS: readonly ThresholdDirection[] = ['at_or_below', 'at_or_above']

export interface Threshold {
  track: string
  value: number
  direction: ThresholdDirection
}

function crossed(threshold: Threshold, value: number): boolean {
  return threshold.direction === 'at_or_below' ? value <= threshold.value : value >= threshold.value
}

/** The primary counter's death threshold. Absent config keeps life at zero. */
export function deathThresholdOf(config: Record<string, unknown>): Threshold {
  return {
    track: primaryTrackOf(config),
    value: numberOf(config.death_threshold) ?? 0,
    direction: pick(config.death_direction, DIRECTIONS, 'at_or_below'),
  }
}

/** A night has a handful of lethal counters, not an unbounded list from a peer. */
const MAX_THRESHOLDS = 16

/**
 * `poison>=10, stamina<=0` -- one setup field, parsed defensively. An entry
 * without a comparison or a number is skipped rather than guessed at.
 */
export function parseThresholds(value: unknown): Threshold[] {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : []
  const out: Threshold[] = []
  for (const entry of list) {
    if (typeof entry !== 'string') continue
    const le = entry.indexOf('<=')
    const ge = entry.indexOf('>=')
    let at = ge
    if (le >= 0 && (ge < 0 || le < ge)) at = le
    if (at < 0) continue
    const track = entry.slice(0, at).trim()
    const parsed = numberOf(entry.slice(at + 2))
    if (track === '' || parsed === null) continue
    out.push({ track, value: parsed, direction: entry.startsWith('<=', at) ? 'at_or_below' : 'at_or_above' })
    if (out.length >= MAX_THRESHOLDS) break
  }
  return out
}

/**
 * Every lethal threshold this game declared. Magic's poison default rides on the
 * toggle that puts the track on the row; an explicit entry overrides it, so a
 * house rule can move poison to 15 without forking the element.
 */
export function thresholdsOf(config: Record<string, unknown>): Threshold[] {
  const out: Threshold[] = [deathThresholdOf(config)]
  if (config.poison === true) out.push({ track: POISON_TRACK, value: POISON_LETHAL, direction: 'at_or_above' })
  for (const threshold of parseThresholds(config.thresholds)) {
    const at = out.findIndex((existing) => existing.track === threshold.track)
    if (at >= 0) out[at] = threshold
    else out.push(threshold)
  }
  return out
}

/**
 * A race counts up: crossing the primary threshold is reaching the target, not
 * dying. The same threshold machinery, read the other way.
 */
export function isRace(config: Record<string, unknown>): boolean {
  return deathThresholdOf(config).direction === 'at_or_above'
}

/** What the board calls a seat that crossed: "out", or "there" in a race. */
export function outLabel(config: Record<string, unknown>): string {
  return isRace(config) ? 'reached' : 'out'
}

/** The board's badge: a track that exists and has crossed its threshold. */
export function isOut(row: CounterRow, config: Record<string, unknown>): boolean {
  return thresholdsOf(config).some((threshold) => {
    const value = trackValue(row, threshold.track)
    return value != null && crossed(threshold, value)
  })
}

/**
 * The finish rule's survival test. A missing track reads as zero here, which is
 * how a life game has always credited an all-out table: a row with no life at
 * all is not a survivor. Distinct from isOut, which only badges a track the
 * game actually tracks.
 */
function isAlive(row: CounterRow, config: Record<string, unknown>): boolean {
  return thresholdsOf(config).every((threshold) => !crossed(threshold, trackValue(row, threshold.track) ?? 0))
}

/** The seats a life game has already eliminated, for dealer rotation to skip. */
export function outSeats(game: ActiveGame): Set<string> {
  const rows = liveCounterView(game).rows
  return new Set(rows.filter((row) => isOut(row, game.config)).map((row) => row.player_id))
}

/**
 * Elimination by total, for a game that scores rounds rather than tapping life.
 * Absent `eliminate_at` means nobody is eliminated: a threshold is required, not
 * inferred from the win condition.
 */
export function eliminatedByScore(
  entries: { player_id: string; value: number }[],
  config: Record<string, unknown>,
): Set<string> {
  const at = numberOf(config.eliminate_at)
  if (at === null) return new Set()
  const threshold: Threshold = {
    track: LIFE_TRACK,
    value: at,
    direction: pick(config.eliminate_direction, DIRECTIONS, 'at_or_above'),
  }
  return new Set(
    entries.filter((entry) => Number.isFinite(entry.value) && crossed(threshold, entry.value)).map((e) => e.player_id),
  )
}

/**
 * In a life game the survivors win. When everybody is out, the table's house
 * rule decides: 'no_winners' credits nobody (a simultaneous elimination is not a
 * win for whoever died last), and the default keeps the original rule -- whoever
 * lasted with the most life did the least dying.
 *
 * Two presets read the same thresholds differently: a race credits whoever
 * reached the target, and a boss pool credits the whole table when the shared
 * counter dies.
 *
 * A race credits *every* seat that has crossed, not only the first: canonical
 * counter state carries no ordering, so after an offline merge two seats can both
 * be past the target and the derivation cannot say who got there first. The
 * finish sheet lets the table name the winner when that happens.
 *
 * `byScore` is the leader the win element already picked from the final scores.
 */
export function eliminationWinners(game: ActiveGame, byScore: string[]): string[] {
  const rows = liveCounterView(game).rows
  const boss = bossSeatOf(game.config)
  if (boss !== null) {
    const bossRow = rows.find((row) => row.player_id === boss.id)
    if (!bossRow || !isOut(bossRow, game.config)) return []
    return game.participants.filter((id) => id !== boss.id)
  }
  if (isRace(game.config)) {
    const reached = rows.filter((row) => isOut(row, game.config)).map((row) => row.player_id)
    return reached.length > 0 ? reached : byScore
  }
  const alive = rows.filter((row) => isAlive(row, game.config))
  if (alive.length > 0 && alive.length < rows.length) return alive.map((row) => row.player_id)
  if (alive.length === 0 && game.config.all_eliminated === 'no_winners') return []
  return byScore
}

/**
 * The house rule for a simultaneous elimination. 'no_winners' credits nobody (a
 * table that all died at once did not win); the default keeps whoever lasted
 * with the most life.
 */
export function allEliminatedOption(): TemplateOption {
  return selectOption('all_eliminated', 'If everyone is eliminated', 'most_life', [
    { value: 'most_life', label: 'Most life wins' },
    { value: 'no_winners', label: 'No winners' },
  ])
}

export function deathThresholdOption(def = 0, min = -100000, max = 100000): TemplateOption {
  return numberOption('death_threshold', 'Out at', def, min, max)
}

export function deathDirectionOption(): TemplateOption {
  return selectOption('death_direction', 'Out when', 'at_or_below', [
    { value: 'at_or_below', label: 'At or below the value' },
    { value: 'at_or_above', label: 'At or above the value (a race)' },
  ])
}

export function thresholdsOption(def = ''): TemplateOption {
  return textOption('thresholds', 'Other lethal counters', def, 'e.g. poison>=10, stamina<=0')
}

export function eliminateAtOption(def = 100, min = -100000, max = 100000): TemplateOption {
  return numberOption('eliminate_at', 'Eliminate at', def, min, max, 'A total that knocks a seat out of the rotation.')
}

export function eliminateDirectionOption(): TemplateOption {
  return selectOption('eliminate_direction', 'Eliminate the', 'at_or_above', [
    { value: 'at_or_above', label: 'Highest totals' },
    { value: 'at_or_below', label: 'Lowest totals' },
  ])
}

export const elimination: Element = { id: 'elimination', options: [allEliminatedOption()] }
