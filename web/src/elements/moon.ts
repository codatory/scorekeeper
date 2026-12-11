// The moon element: Hearts' shoot-the-moon house rule.
//
// The queen of spades sets both the quick jump a round entry offers and the
// total a moon is worth, so one number drives the whole rule. Shooting the moon
// means taking every point in the round: thirteen hearts at one point each plus
// the queen. The house rule here is the one the template blurb documents -- the
// shooter takes the negative, everybody else is untouched.

import { intIn } from './config'
import type { Element } from './index'
import { numberOption, toggleOption } from './options'

/** Thirteen hearts, one point each. */
export const HEART_POINTS = 13

export function queenOfSpadesOf(config: Record<string, unknown>): number {
  return intIn(config.queen_of_spades, 0, 26, 13)
}

/** Off unless the template explicitly turned it on, so no other ledger inherits it. */
export function moonEnabled(config: Record<string, unknown>): boolean {
  return config.shoot_the_moon === true
}

/** What a made moon is worth to the shooter, as a negative round total. */
export function moonTotal(config: Record<string, unknown>): number {
  return HEART_POINTS + queenOfSpadesOf(config)
}

export function queenOfSpadesOption() {
  return numberOption('queen_of_spades', 'Queen of spades penalty', 13, 0, 26)
}

export function shootTheMoonOption() {
  return toggleOption('shoot_the_moon', 'Allow shooting the moon', true)
}

export const moon: Element = { id: 'moon', options: [queenOfSpadesOption(), shootTheMoonOption()] }
