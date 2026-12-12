// The bracket element: tournaments over the night.
//
// Canonical state is the declaration (format, players, swiss rounds) and the
// recorded results. Everything else is derived here: seedings, byes, advancement,
// the losers-bracket routing and the swiss pairings. Because the draw is a pure
// function of canonical state, an older precached shell draws the same bracket as
// a newer one, and two phones that recorded results offline converge on the same
// tree once the events land.
//
// Results are events, never a mutation of a pairing: a match id is deterministic
// (`W2-1`, `L3-0`, `S4-2`, `GF-0`), so a result recorded on one phone fills the
// same slot on every other.

import type { Bracket } from '../domain/types'

export type BracketFormat = Bracket['format']

export const BRACKET_FORMATS = [
  { value: 'single', label: 'Single elimination' },
  { value: 'double', label: 'Double elimination' },
  { value: 'swiss', label: 'Swiss' },
] as const

export interface Match {
  id: string
  /** 1-based round within its side of the draw. */
  round: number
  side: 'W' | 'L' | 'GF' | 'S'
  a: string | null
  b: string | null
  winner: string | null
  /** Both seats are known, so the match can be played. */
  ready: boolean
  /** One seat is empty: the other advances without a game. */
  bye: boolean
}

export interface BracketStanding {
  player_id: string
  wins: number
  losses: number
  played: number
}

export interface BracketView {
  format: BracketFormat
  matches: Match[]
  champion: string | null
  standings: BracketStanding[]
}

function nextPowerOfTwo(n: number): number {
  let size = 1
  while (size < n) size *= 2
  return Math.max(2, size)
}

/**
 * Standard bracket seeding, so seed 1 and seed 2 can only meet in the final:
 * 8 players draw (1,8),(4,5),(2,7),(3,6).
 */
export function seedSlots(size: number): number[] {
  let slots = [1, 2]
  while (slots.length < size) {
    const n = slots.length * 2
    const next: number[] = []
    for (const seed of slots) next.push(seed, n + 1 - seed)
    slots = next
  }
  return slots
}

interface Draw {
  matches: Match[]
  byId: Map<string, Match>
}

function record(draw: Draw, match: Match, results: Record<string, string>): Match {
  const recorded = Object.hasOwn(results, match.id) ? results[match.id] : null
  const byeWinner = match.bye ? (match.a ?? match.b) : null
  const winner = recorded ?? byeWinner
  const out: Match = { ...match, winner, ready: match.a !== null && (match.b !== null || match.bye) }
  draw.matches.push(out)
  draw.byId.set(out.id, out)
  return out
}

function winnerOf(draw: Draw, id: string): string | null {
  return draw.byId.get(id)?.winner ?? null
}

/** The player who lost a decided match, or null while it is undecided or a bye. */
function loserOf(draw: Draw, id: string): string | null {
  const match = draw.byId.get(id)
  if (!match || match.winner === null || match.bye) return null
  return match.winner === match.a ? match.b : match.a
}

function eliminationDraw(players: string[], results: Record<string, string>, double: boolean): Draw {
  const size = nextPowerOfTwo(players.length)
  const rounds = Math.log2(size)
  const slots = seedSlots(size)
  const seedPlayer = (seed: number): string | null => players[seed - 1] ?? null
  const draw: Draw = { matches: [], byId: new Map() }

  for (let round = 1; round <= rounds; round++) {
    const count = size / 2 ** round
    for (let i = 0; i < count; i++) {
      const a = round === 1 ? seedPlayer(slots[2 * i]!) : winnerOf(draw, `W${round - 1}-${2 * i}`)
      const b = round === 1 ? seedPlayer(slots[2 * i + 1]!) : winnerOf(draw, `W${round - 1}-${2 * i + 1}`)
      const bye = round === 1 && (a === null) !== (b === null)
      record(draw, { id: `W${round}-${i}`, round, side: 'W', a, b, winner: null, ready: false, bye }, results)
    }
  }

  if (!double || rounds < 2) return draw

  // The losers bracket alternates: a minor round pairs the previous winners (or
  // the first-round losers), a major round feeds each of them a loser from the
  // winners bracket, crossed so an immediate rematch is avoided.
  for (let r = 1; r <= rounds - 1; r++) {
    const count = size / 2 ** (r + 1)
    const minor = 2 * r - 1
    const major = 2 * r
    for (let i = 0; i < count; i++) {
      const a = r === 1 ? loserOf(draw, `W1-${2 * i}`) : winnerOf(draw, `L${minor - 1}-${2 * i}`)
      const b = r === 1 ? loserOf(draw, `W1-${2 * i + 1}`) : winnerOf(draw, `L${minor - 1}-${2 * i + 1}`)
      record(draw, { id: `L${minor}-${i}`, round: minor, side: 'L', a, b, winner: null, ready: false, bye: false }, results)
    }
    for (let i = 0; i < count; i++) {
      const a = winnerOf(draw, `L${minor}-${i}`)
      const b = loserOf(draw, `W${r + 1}-${count - 1 - i}`)
      record(draw, { id: `L${major}-${i}`, round: major, side: 'L', a, b, winner: null, ready: false, bye: false }, results)
    }
  }

  const wbChampion = winnerOf(draw, `W${rounds}-0`)
  const lbChampion = winnerOf(draw, `L${2 * (rounds - 1)}-0`)
  const grand = record(
    draw,
    { id: 'GF-0', round: 1, side: 'GF', a: wbChampion, b: lbChampion, winner: null, ready: false, bye: false },
    results,
  )
  // The bracket reset: the winners-bracket player has not lost yet, so a loss
  // here sends both back for one more game.
  if (grand.winner !== null && grand.winner === lbChampion) {
    record(
      draw,
      { id: 'GF-1', round: 2, side: 'GF', a: wbChampion, b: lbChampion, winner: null, ready: false, bye: false },
      results,
    )
  }
  return draw
}

/** Everyone a player has already met, so swiss can avoid a rematch. */
function metPairs(matches: Match[]): Set<string> {
  const met = new Set<string>()
  for (const match of matches) {
    if (match.a === null || match.b === null) continue
    met.add(`${match.a}|${match.b}`)
    met.add(`${match.b}|${match.a}`)
  }
  return met
}

/**
 * A complete pairing with no rematch, searched backtracking from the top of the
 * standings so the leaders meet each other first. Greedy alone is not enough: it
 * can paint itself into a corner where a repeat is forced even though a clean
 * schedule exists. The search is bounded -- at table scale it either finds one
 * quickly or there is not one, and the greedy fallback then minimises repeats.
 */
function cleanMatching(order: string[], met: Set<string>): [string, string][] | null {
  const pairs: [string, string][] = []
  let nodes = 0
  const search = (remaining: string[]): boolean => {
    if (remaining.length === 0) return true
    if (++nodes > 20000) return false
    const a = remaining[0]!
    const rest = remaining.slice(1)
    for (const b of rest) {
      if (met.has(`${a}|${b}`)) continue
      pairs.push([a, b])
      if (search(rest.filter((id) => id !== b))) return true
      pairs.pop()
    }
    return false
  }
  return search(order) ? pairs : null
}

/** The fallback: first unmet opponent, else the first available -- a repeat beats no game. */
function greedyMatching(order: string[], met: Set<string>): [string, string][] {
  const pairs: [string, string][] = []
  const used = new Set<string>()
  for (let i = 0; i < order.length; i++) {
    const a = order[i]!
    if (used.has(a)) continue
    used.add(a)
    let opponent: string | null = null
    for (let j = i + 1; j < order.length; j++) {
      const b = order[j]!
      if (!used.has(b) && !met.has(`${a}|${b}`)) {
        opponent = b
        break
      }
    }
    opponent ??= order.find((id) => !used.has(id)) ?? null
    if (opponent === null) continue
    used.add(opponent)
    pairs.push([a, opponent])
  }
  return pairs
}

function swissDraw(players: string[], rounds: number, results: Record<string, string>): Draw {
  const draw: Draw = { matches: [], byId: new Map() }
  const wins = new Map(players.map((id) => [id, 0]))

  for (let round = 1; round <= rounds; round++) {
    // A round is drawn only once the previous one is complete: pairings depend on
    // every result before them, and a half-drawn round would reshuffle under the
    // table as results landed.
    if (round > 1) {
      const previous = draw.matches.filter((match) => match.round === round - 1)
      if (previous.some((match) => match.winner === null)) break
    }

    const order =
      round === 1
        ? [...players]
        : [...players].sort((a, b) => (wins.get(b) ?? 0) - (wins.get(a) ?? 0) || players.indexOf(a) - players.indexOf(b))

    const met = metPairs(draw.matches)
    // The odd seat out gets the bye, and it goes to the bottom of the standings.
    const field = [...order]
    const bye = field.length % 2 === 1 ? (field.pop() ?? null) : null
    const pairs = cleanMatching(field, met) ?? greedyMatching(field, met)
    if (bye !== null) pairs.push([bye, ''])

    let index = 0
    for (const [a, b] of pairs) {
      const opponent = b === '' ? null : b
      const match = record(
        draw,
        {
          id: `S${round}-${index}`,
          round,
          side: 'S',
          a,
          b: opponent,
          winner: null,
          ready: false,
          bye: opponent === null,
        },
        results,
      )
      index += 1
      if (match.winner !== null) wins.set(match.winner, (wins.get(match.winner) ?? 0) + 1)
    }
  }
  return draw
}

function standingsOf(players: string[], matches: Match[]): BracketStanding[] {
  const table = new Map(players.map((id) => [id, { player_id: id, wins: 0, losses: 0, played: 0 }]))
  for (const match of matches) {
    if (match.winner === null) continue
    // The reducer only checks that a recorded winner is in the draw, not that it
    // is a seat of this match. A result naming neither seat must not credit one
    // and book a phantom loss to the other.
    if (match.winner !== match.a && match.winner !== match.b) continue
    const winner = table.get(match.winner)
    if (winner) {
      winner.wins += 1
      winner.played += 1
    }
    const loser = match.winner === match.a ? match.b : match.a
    if (loser !== null) {
      const row = table.get(loser)
      if (row) {
        row.losses += 1
        row.played += 1
      }
    }
  }
  return [...table.values()].sort((a, b) => b.wins - a.wins || a.losses - b.losses || players.indexOf(a.player_id) - players.indexOf(b.player_id))
}

/** The whole draw, derived from the declaration and the recorded results. */
export function bracketView(bracket: Bracket): BracketView {
  const players = bracket.players
  const results = bracket.results ?? {}
  const draw =
    bracket.format === 'swiss'
      ? swissDraw(players, bracket.rounds, results)
      : eliminationDraw(players, results, bracket.format === 'double')

  let champion: string | null = null
  if (bracket.format === 'single') {
    const size = nextPowerOfTwo(players.length)
    champion = winnerOf(draw, `W${Math.log2(size)}-0`)
  } else if (bracket.format === 'double') {
    // A reset means the first final did not decide it: the winners-bracket player
    // had not lost yet, so falling back to GF-0 would crown the wrong side.
    const reset = draw.byId.has('GF-1')
    champion = reset ? winnerOf(draw, 'GF-1') : winnerOf(draw, 'GF-0')
  } else {
    const last = draw.matches.filter((match) => match.round === bracket.rounds)
    if (last.length > 0 && last.every((match) => match.winner !== null)) {
      champion = standingsOf(players, draw.matches)[0]?.player_id ?? null
    }
  }

  return { format: bracket.format, matches: draw.matches, champion, standings: standingsOf(players, draw.matches) }
}

/** Why this tournament cannot start, in plain language, or null when it can. */
export function bracketProblem(format: BracketFormat, playerCount: number, rounds: number): string | null {
  if (playerCount < 2) return 'A tournament needs at least two players.'
  if (playerCount > 32) return 'A draw holds at most 32 players.'
  // A losers bracket inherits its seats from the winners bracket's losers. A
  // first-round bye has no loser, so a non-power-of-two field leaves losers
  // matches with an empty seat that can never be decided, and the draw stalls
  // short of a champion. Byes in double elimination are a different format.
  if (format === 'double' && (playerCount < 4 || (playerCount & (playerCount - 1)) !== 0)) {
    return 'Double elimination needs 4, 8, 16 or 32 players — a field with byes cannot fill the losers bracket.'
  }
  if (format === 'swiss' && (!Number.isInteger(rounds) || rounds < 1 || rounds > 16)) {
    return 'Swiss needs between 1 and 16 whole rounds.'
  }
  return null
}
