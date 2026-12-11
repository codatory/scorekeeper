// The categories element: an end-of-game sheet summed once.
//
// Category names are data. `ages` parameterizes the military conflict entry for
// 7 Wonders, where each age scores a different conflict token.

import type { ActiveGame } from '../domain/types'
import { intIn, labelList } from './config'
import { ownNumber } from '../lib/own'
import type { Element } from './index'
import { numberOption, textOption, type TemplateOption } from './options'
import { roundCountOf } from './rounds'
import { entityIds } from './teams'
import { pickLeader, type Leader } from './win'

/** The category a declared round count expands into per-round columns. */
export const ROUND_BONUS_CATEGORY = 'end_round'

/** The category the per-age conflict tokens apply to. */
export const MILITARY_CATEGORY = 'military'

/** How many ages the game declared; 0 when it has no age structure at all. */
export function agesOf(config: Record<string, unknown>): number {
  const raw = config.ages
  if (raw === undefined || raw === null || String(raw).trim() === '') return 0
  return intIn(raw, 1, 4, 3)
}

/**
 * The military conflict tokens for the declared ages: age i scores +(2i-1) for
 * the winner and -1 for the loser, so a three-age game offers 1, 3 and 5 as quick
 * jumps (the sheet renders each both ways). The cell still holds the net sum.
 */
export function militaryTokens(config: Record<string, unknown>): number[] {
  const ages = agesOf(config)
  const tokens: number[] = []
  for (let age = 1; age <= ages; age++) tokens.push(2 * age - 1)
  return tokens
}

export interface CategoryRow {
  player_id: string
  values: Record<string, number>
  total: number
}

export interface CategoryView {
  categories: string[]
  rows: CategoryRow[]
  leader: Leader | null
}

/**
 * Category names come from the template, which may declare them as an array or as
 * a comma-separated setup field. A declared round count expands the round-bonus
 * category into one column per round, so each round's bonus is entered separately.
 */
function configuredCategories(config: Record<string, unknown>): string[] {
  const names = labelList(config.categories)
  const rounds = roundCountOf(config)
  if (rounds <= 0) return names
  const out: string[] = []
  for (const name of names) {
    if (name !== ROUND_BONUS_CATEGORY) {
      out.push(name)
      continue
    }
    for (let n = 1; n <= rounds; n++) out.push(`${ROUND_BONUS_CATEGORY}_${n}`)
  }
  return out
}

export function categoryTallyView(game: ActiveGame): CategoryView {
  const categories = new Set<string>(configuredCategories(game.config))
  for (const perPlayer of Object.values(game.categories)) {
    for (const category of Object.keys(perPlayer)) categories.add(category)
  }
  const ordered = [...categories]

  const rows = entityIds(game).map<CategoryRow>((playerID) => {
    const tapped = game.categories[playerID] ?? {}
    const values: Record<string, number> = {}
    let total = 0
    for (const category of ordered) {
      const value = ownNumber(tapped, category) ?? 0
      values[category] = value
      total += value
    }
    return { player_id: playerID, values, total }
  })

  return {
    categories: ordered,
    rows,
    // Category tallies are always highest-wins by design; pass it explicitly so
    // the assumption is visible rather than relying on pickLeader's default.
    leader: pickLeader(rows.map((row) => ({ player_id: row.player_id, value: row.total })), 'highest'),
  }
}

export function categoriesOption(def: string): TemplateOption {
  return textOption('categories', 'Categories', def)
}

export function agesOption(): TemplateOption {
  return numberOption('ages', 'Ages', 3, 1, 4)
}

export const categories: Element = {
  id: 'categories',
  scores(game) {
    return Object.fromEntries(categoryTallyView(game).rows.map((row) => [row.player_id, row.total]))
  },
}
