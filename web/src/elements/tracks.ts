// The tracks element: live counters a player taps one-handed.
//
// The named tracks are config, not state: a fresh game stores nothing until
// somebody taps, and the starting value is supplied by the derived view. That is
// what lets a generic HP game be the same engine as Commander with different
// numbers (roadmap Phase 1).

import type { ActiveGame } from '../domain/types'
import { numberOf } from './config'
import { own, ownNumber } from '../lib/own'
import type { Element } from './index'
import { numberOption, toggleOption } from './options'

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
  if (startingLife !== null && out[LIFE_TRACK] == null) out[LIFE_TRACK] = Math.trunc(startingLife)
  return out
}

export function liveCounterView(game: ActiveGame): CounterView {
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
  const ordered = [...tracks]

  const rows = game.participants.map((playerID) => {
    const tapped = game.counters[playerID] ?? {}
    const tracksOut: CounterCell[] = ordered.map((name) => {
      const tappedValue = ownNumber(tapped, name)
      if (tappedValue != null) return { name, value: tappedValue, from_template: false }
      const fallback = own(defaults, name) ?? 0
      return { name, value: fallback, from_template: true }
    })
    return { player_id: playerID, tracks: tracksOut }
  })

  return { tracks: ordered, rows }
}

/** The value of one track on a row, or null when the row has no such track. */
export function trackValue(row: CounterRow, name: string): number | null {
  return row.tracks.find((cell) => cell.name === name)?.value ?? null
}

/**
 * The damage jumps a Commander table actually reaches for. A parameter of the
 * counter, not a property of one game: roadmap Phase 1 makes it configurable.
 */
export const QUICK_DELTAS = [-10, -5, -3, -1, 1, 5]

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

export function startingLifeOption() {
  return numberOption('starting_life', 'Starting life', 40, 1, 100)
}

export function commanderDamageOption() {
  return toggleOption('commander_damage', 'Track commander damage', true)
}

export function poisonOption() {
  return toggleOption('poison', 'Track poison counters', true)
}

export const tracks: Element = {
  id: 'tracks',
  options: [startingLifeOption(), commanderDamageOption(), poisonOption()],
  // A life game's final score is the life track. The elimination element decides
  // who that score actually crowns.
  scores(game) {
    return Object.fromEntries(
      liveCounterView(game).rows.map((row) => [row.player_id, trackValue(row, LIFE_TRACK) ?? 0]),
    )
  },
}
