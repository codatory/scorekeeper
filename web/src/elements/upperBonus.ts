// The upper-section bonus element: Yahtzee's +35 for 63 or more up top.
//
// Positional by design -- the first six rounds are the upper section -- so the
// rule needs no extra canonical state, only the round scores already recorded.
// It is off unless the template explicitly turned it on, so a generic ledger
// never grows a bonus nobody asked for.

import type { RoundData } from '../domain/types'
import { own } from '../lib/own'
import type { Element } from './index'
import { toggleOption } from './options'

export const UPPER_ROUNDS = 6
export const UPPER_THRESHOLD = 63
export const UPPER_BONUS = 35

export interface UpperBonusReport {
  active: boolean
  /** Plain-language reason the bonus is not running, when there is one. */
  note: string | null
  byPlayer: Record<string, number>
}

/**
 * `configuredRounds` is passed in rather than read here: the round count belongs
 * to the rounds element, and importing it would make the two elements circular.
 * 0 means play it by ear, which still has all six upper rounds available.
 */
export function upperBonusReport(
  config: Record<string, unknown>,
  rounds: RoundData[],
  participants: string[],
  configuredRounds: number,
): UpperBonusReport {
  const off: UpperBonusReport = { active: false, note: null, byPlayer: {} }
  if (config.bonus_above_63 !== true) return off
  if (configuredRounds > 0 && configuredRounds < UPPER_ROUNDS) {
    return {
      active: false,
      note: `The upper bonus needs all ${UPPER_ROUNDS} upper rounds; this game has ${configuredRounds}.`,
      byPlayer: {},
    }
  }

  const byPlayer: Record<string, number> = {}
  for (const playerID of participants) {
    let upper = 0
    for (let n = 1; n <= UPPER_ROUNDS; n++) {
      const round = rounds.find((entry) => entry.round === n)
      upper += own(round?.scores ?? {}, playerID) ?? 0
    }
    byPlayer[playerID] = upper >= UPPER_THRESHOLD ? UPPER_BONUS : 0
  }
  return { active: true, note: null, byPlayer }
}

export function bonusAbove63Option() {
  return toggleOption('bonus_above_63', 'Upper-section bonus above 63', true)
}

export const upperBonus: Element = { id: 'upper_bonus', options: [bonusAbove63Option()] }
