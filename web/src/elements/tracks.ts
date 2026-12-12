// The tracks element: live counters a player taps one-handed.
//
// The named tracks are config, not state: a fresh game stores nothing until
// somebody taps, and the starting value is supplied by the derived view. That is
// what lets a generic HP game be the same engine as Commander with different
// numbers (roadmap Phase 1).

import type { ActiveGame } from '../domain/types'
import { numberOf } from './config'
import { own, ownNumber } from '../lib/own'
import { colorForIndex } from '../lib/colors'
import type { Element } from './index'
import { numberOption, textOption, toggleOption } from './options'

/**
 * The track names this element defines. The elimination element reads them to
 * decide who is out; one definition, so a view can never disagree with the
 * evening ledger about which track is life.
 */
export const LIFE_TRACK = 'life'
export const POISON_TRACK = 'poison'
export const COMMANDER_TRACK = 'commander'

export interface CounterCell {
  name: string
  value: number
  /** True when nothing was tapped and the template default is being shown. */
  from_template: boolean
}

export interface CounterRow {
  player_id: string
  tracks: CounterCell[]
}

export interface CounterView {
  tracks: string[]
  rows: CounterRow[]
  /** The track this game scores and counts down -- life, or cribbage points. */
  primary: string
}

/**
 * The primary counter's name. Commander counts life; cribbage counts points up
 * to 121. Naming it in config is what lets one engine carry both without a
 * special case, and the elimination element reads the same name so the badge and
 * the finish rule cannot disagree about which track matters.
 */
export function primaryTrackOf(config: Record<string, unknown>): string {
  const raw = config.primary_track
  if (typeof raw !== 'string') return LIFE_TRACK
  const name = raw.trim()
  return name === '' || name.includes(':') ? LIFE_TRACK : name
}

/**
 * A seat owned by the table rather than by a person: the co-op boss pool is one
 * counter everybody hits. It is declared in config, so it needs no roster row
 * and no canonical state -- the reducer already accepts any entity id.
 */
export interface TableSeat {
  id: string
  name: string
  color: string
}

/** Fixed, so a synced config and a local one name the same seat. */
export const BOSS_SEAT_ID = 'table_boss'

export function bossSeatOf(config: Record<string, unknown>): TableSeat | null {
  if (config.boss_pool !== true) return null
  const raw = config.boss_name
  const name = typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : 'Boss'
  // From the curated palette, and not its first entry: that is the default first
  // partnership's colour, and the table's counter must not look like a team.
  return { id: BOSS_SEAT_ID, name, color: colorForIndex(5) }
}

/**
 * Template defaults (a Commander player's 40 life) are applied here rather than
 * written into canonical state, so a fresh game stores nothing until a player
 * actually taps a counter.
 */
function templateDefaults(config: Record<string, unknown>): Record<string, number> {
  const out: Record<string, number> = {}
  const initial = config.initial
  if (initial && typeof initial === 'object') {
    for (const [key, value] of Object.entries(initial as Record<string, unknown>)) {
      // The same unset guard as starting_life below: Number(null), Number('')
      // and Number([]) are all 0, and a blank field is not a deliberate zero.
      const n = numberOf(value)
      if (n !== null) out[key] = Math.trunc(n)
    }
  }
  const rawLife = config.starting_life
  const startingLife = numberOf(rawLife)
  const primary = primaryTrackOf(config)
  if (startingLife !== null && out[primary] == null) out[primary] = Math.trunc(startingLife)
  return out
}

export function liveCounterView(game: ActiveGame): CounterView {
  const primary = primaryTrackOf(game.config)
  const configured = Array.isArray(game.config.tracks)
    ? (game.config.tracks as unknown[]).map(String)
    : []
  const defaults = templateDefaults(game.config)

  const tracks = new Set<string>([...configured, ...Object.keys(defaults)])
  for (const perPlayer of Object.values(game.counters)) {
    for (const track of Object.keys(perPlayer)) tracks.add(track)
  }
  if (game.config.commander_damage === true) tracks.add(COMMANDER_TRACK)
  if (game.config.poison === true) tracks.add(POISON_TRACK)
  // The primary counter leads the row when the game has one at all. A game that
  // declared no tracks still shows none: forcing one in would invent a counter
  // nobody asked for.
  const ordered = tracks.has(primary) ? [primary, ...[...tracks].filter((name) => name !== primary)] : [...tracks]

  // A boss pool is one shared counter: the table seat is the only row, and the
  // humans are credited together when it dies.
  const boss = bossSeatOf(game.config)
  const rowIds = boss !== null ? [boss.id] : game.participants

  const rows = rowIds.map((playerID) => {
    const tapped = game.counters[playerID] ?? {}
    const tracksOut: CounterCell[] = ordered.map((name) => {
      const tappedValue = ownNumber(tapped, name)
      if (tappedValue != null) return { name, value: tappedValue, from_template: false }
      const fallback = own(defaults, name) ?? 0
      return { name, value: fallback, from_template: true }
    })
    return { player_id: playerID, tracks: tracksOut }
  })

  return { tracks: ordered, rows, primary }
}

/** The value of one track on a row, or null when the row has no such track. */
export function trackValue(row: CounterRow, name: string): number | null {
  return row.tracks.find((cell) => cell.name === name)?.value ?? null
}

/**
 * The damage jumps a Commander table actually reaches for, and the default for
 * any other counter. A parameter of the counter, not a property of one game.
 */
export const QUICK_DELTAS = [-10, -5, -3, -1, 1, 5]

/** A jump button holds three digits; a burst of taps is bounded by the count. */
const MAX_QUICK_DELTA = 999
const MAX_QUICK_DELTAS = 12

/**
 * The tap amounts this game offers. An absent or blank list keeps the Commander
 * defaults rather than leaving the tile with no way to subtract.
 */
export function quickDeltasOf(config: Record<string, unknown>): number[] {
  const raw = config.quick_deltas
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : []
  const out: number[] = []
  for (const entry of list) {
    const parsed = numberOf(entry)
    if (parsed === null) continue
    const delta = Math.trunc(parsed)
    if (delta === 0 || Math.abs(delta) > MAX_QUICK_DELTA || out.includes(delta)) continue
    out.push(delta)
    if (out.length >= MAX_QUICK_DELTAS) break
  }
  return out.length > 0 ? out : [...QUICK_DELTAS]
}

/**
 * The optional floor and ceiling of the primary counter. Enforced where a tap
 * becomes an event, never in the reducer: a delta sum has to stay commutative,
 * and a peer's out-of-bounds write must still fold safely.
 */
export function clampTrackValue(config: Record<string, unknown>, track: string, value: number): number {
  if (track !== primaryTrackOf(config) || !Number.isFinite(value)) return value
  const floor = numberOf(config.floor)
  const ceiling = numberOf(config.ceiling)
  let out = value
  if (floor !== null) out = Math.max(floor, out)
  if (ceiling !== null) out = Math.min(ceiling, out)
  return out
}

/**
 * The value a track holds in canonical state, or undefined when nothing was
 * tapped yet. Own-property lookups: the boundary refuses prototype-member ids,
 * but the view layer stays defensive -- a key shadowing an Object.prototype
 * member must read as "no value of its own", never as the inherited function.
 */
export function storedTrack(game: ActiveGame, playerID: string, track: string): number | undefined {
  return Object.hasOwn(game.counters, playerID) && Object.hasOwn(game.counters[playerID], track)
    ? game.counters[playerID][track]
    : undefined
}

/** Whether a tap would clamp to a no-op at the configured bound. */
export function atTrackBound(config: Record<string, unknown>, track: string, value: number, delta: number): boolean {
  return clampTrackValue(config, track, value + delta) === value
}

export function startingLifeOption(def = 40, min = 1, max = 100) {
  return numberOption('starting_life', 'Starting life', def, min, max)
}

export function commanderDamageOption() {
  return toggleOption('commander_damage', 'Track commander damage', true)
}

export function poisonOption() {
  return toggleOption('poison', 'Track poison counters', true)
}

/** The tap amounts, for a game whose counter is not Commander life. */
export function quickDeltasOption(def = QUICK_DELTAS.join(',')) {
  return textOption('quick_deltas', 'Quick taps', def, 'Comma-separated, e.g. -5,-1,+1,+5.')
}

export function floorOption(def = 0) {
  return numberOption('floor', 'Lowest value', def, -100000, 100000, 'Taps cannot take the counter below it.')
}

export function bossPoolOption() {
  return toggleOption('boss_pool', 'One shared counter', false, 'The whole table hits the same pool; everyone wins when it dies.')
}

export function bossNameOption() {
  return textOption('boss_name', 'Counter name', 'Boss')
}

export const tracks: Element = {
  id: 'tracks',
  options: [startingLifeOption(), commanderDamageOption(), poisonOption()],
  // A life game's final score is the life track. The elimination element decides
  // who that score actually crowns. A table seat is not a competitor: the boss's
  // life is the table's progress, not a score anybody wins with.
  scores(game) {
    const boss = bossSeatOf(game.config)
    const view = liveCounterView(game)
    return Object.fromEntries(
      view.rows
        .filter((row) => row.player_id !== boss?.id)
        .map((row) => [row.player_id, trackValue(row, view.primary) ?? 0]),
    )
  },
}
