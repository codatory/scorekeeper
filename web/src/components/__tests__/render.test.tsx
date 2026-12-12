import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { applyEvent } from '../../domain/reduce'
import { RoomState, newRoomState } from '../../domain/types'
import {
  BANK,
  BOSS_POOL,
  CHESS,
  CRIBBAGE,
  EUCHRE,
  GENERIC_ROUND_LEDGER,
  HEARTS,
  LIFE_COUNTER,
  MTG_COMMANDER,
  OHHELL,
  POKER,
  RACE_TO_TARGET,
  SPADES,
  WINGSPAN,
  YAHTZEE,
  configDefaults,
  genericTemplate,
} from '../../templates'
import { starterByName } from '../../templates/presets'
import { defaultTeams } from '../../elements/teams'
import { TeamSetup } from '../TeamSetup'
import * as A from '../../state/actions'
import { Home } from '../../pages/Home'
import { CategoryBoard } from '../engines/CategoryBoard'
import { BankBoard } from '../engines/BankBoard'
import { BankTv } from '../elements/Bank'
import { TimerPanel, TimerTv } from '../elements/Timer'
import { CribbageTv } from '../elements/Cribbage'
import { bankView, potAwards } from '../../elements/bank'
import { BracketPanel } from '../Bracket'
import { TableSettings } from '../TableSettings'
import { CounterBoard } from '../engines/CounterBoard'
import { LedgerBoard } from '../engines/LedgerBoard'
import { WageringBoard } from '../engines/WageringBoard'
import { NumberSheet } from '../NumberSheet'
import { statusView } from '../StatusPill'
import { RosterPanel } from '../RosterPanel'
import { GameSetup } from '../GameSetup'
import { CategoryTv } from '../elements/Categories'
import { LedgerTv } from '../elements/Rounds'
import { TracksTv } from '../elements/Tracks'
import { WageringTv } from '../elements/Wagering'

// Server-rendering the boards is the cheapest way to prove they neither throw nor
// reach for a field that canonical state does not have.
function run(state: RoomState, action: A.Action): void {
  applyEvent(state, A.toEvent('K7M9', 'cli_me', action))
}

function seated(...names: string[]): RoomState {
  const state = newRoomState('K7M9')
  for (const name of names) run(state, A.addPlayer(state, name))
  return state
}

function ohHell(hook = false): { state: RoomState; game: NonNullable<RoomState['active_game']> } {
  const state = seated('Ana Bo', 'Bram Cai')
  run(
    state,
    A.startGame(state, OHHELL, state.player_order, {
      round_progression: 'descending',
      max_cards: 3,
      scoring_preset: 'classic_10_plus_bid',
      hook,
      zero_bid_bonus: 0,
    }),
  )
  return { state, game: state.active_game! }
}

describe('boards', () => {
  it('renders the front door', () => {
    const html = renderToStaticMarkup(<Home />)
    expect(html).toContain('Scorekeeper')
    expect(html).toContain('Create a room')
    expect(html).toContain('Join a table')
  })

  it('renders the Oh Hell bidding phase', () => {
    const { state, game } = ohHell()
    const html = renderToStaticMarkup(<WageringBoard state={state} game={game} dispatch={() => undefined} />)
    expect(html).toContain('Round 1')
    expect(html).toContain('Ana Bo')
    expect(html).toContain('Bidding')
    expect(html).toContain('Enter tricks')
    expect(html).toContain('Running totals')
  })

  it('warns about the Hook while the dealer is the last to bid', () => {
    const { state, game } = ohHell(true)
    const [, bram] = state.player_order
    // Ana is the dealer, so Bram bidding last-but-one is what arms the rule.
    run(state, A.setBid(state, game, bram, 1))
    const html = renderToStaticMarkup(<WageringBoard state={state} game={game} dispatch={() => undefined} />)
    expect(html).toContain('The Hook')
    expect(html).toContain('may not bid')
  })

  it('switches to the tricks phase', () => {
    const { state, game } = ohHell()
    const [ana, bram] = state.player_order
    run(state, A.setBid(state, game, ana, 1))
    run(state, A.setBid(state, game, bram, 2))
    run(state, A.setPhase(game, 'scoring'))
    const html = renderToStaticMarkup(<WageringBoard state={state} game={game} dispatch={() => undefined} />)
    expect(html).toContain('next round')
    expect(html).toContain('Tricks')
  })

  it('renders a round ledger with totals', () => {
    const state = seated('Ana', 'Bram')
    run(state, A.startGame(state, GENERIC_ROUND_LEDGER, state.player_order))
    const game = state.active_game!
    run(state, A.setCell(state, game, state.player_order[0], 1, 120))
    const html = renderToStaticMarkup(<LedgerBoard state={state} game={game} dispatch={() => undefined} />)
    expect(html).toContain('120')
    expect(html).toContain('Add round')
    expect(html).toContain('Highest total wins')
  })

  it('shows a live counter its template starting life', () => {
    const state = seated('Ana', 'Bram')
    run(state, A.startGame(state, MTG_COMMANDER, state.player_order))
    const game = state.active_game!
    const html = renderToStaticMarkup(<CounterBoard state={state} game={game} dispatch={() => undefined} />)
    expect(html).toContain('40')
    expect(html).toContain('Commander damage')
  })

  it('renders a category sheet', () => {
    const state = seated('Ana', 'Bram')
    run(state, A.startGame(state, WINGSPAN, state.player_order))
    const game = state.active_game!
    run(state, A.setTrack(state, game, state.player_order[0], 'eggs', 9))
    const html = renderToStaticMarkup(<CategoryBoard state={state} game={game} dispatch={() => undefined} />)
    // The label is capitalised in CSS, so the markup keeps the template's word.
    expect(html).toContain('eggs')
    expect(html).toContain('Total')
    expect(html).toContain('9')
  })

  it('names the Wingspan round-bonus columns', () => {
    const state = seated('Ana', 'Bram')
    run(state, A.startGame(state, WINGSPAN, state.player_order))
    const html = renderToStaticMarkup(<CategoryBoard state={state} game={state.active_game!} dispatch={() => undefined} />)
    expect(html).toContain('end round 1')
    expect(html).toContain('end round 4')
  })

  it('plays Hearts lowest-wins and says when the threshold is reached', () => {
    const state = seated('Ana', 'Bram')
    run(state, A.startGame(state, HEARTS, state.player_order))
    const game = state.active_game!
    const [ana, bram] = state.player_order
    run(state, A.setCell(state, game, ana, 1, 100))
    run(state, A.setCell(state, game, bram, 1, 5))
    const html = renderToStaticMarkup(<LedgerBoard state={state} game={game} dispatch={() => undefined} />)
    expect(html).toContain('Lowest total wins')
    expect(html).toContain('Game over at 100')
    expect(html).toContain('Ana')
  })

  it('shows the whole Yahtzee sheet with its named categories and the upper bonus', () => {
    const state = seated('Ana', 'Bram')
    run(state, A.startGame(state, YAHTZEE, state.player_order))
    const game = state.active_game!
    const [ana] = state.player_order
    // 11 in each of the six upper rounds is 66, which earns the +35.
    for (let round = 1; round <= 6; round++) run(state, A.setCell(state, game, ana, round, 11))
    const html = renderToStaticMarkup(<LedgerBoard state={state} game={game} dispatch={() => undefined} />)
    expect(html).toContain('Aces')
    expect(html).toContain('Chance')
    expect(html).toContain('All 13 rounds are on the sheet.')
    expect(html).toContain('Upper bonus +35')
    expect(html).toContain('101')
  })

  it('offers the moon write in the round entry sheet', () => {
    const html = renderToStaticMarkup(
      <NumberSheet
        title="Ana — round 1"
        value={0}
        onSave={() => undefined}
        onDismiss={() => undefined}
        action={{ label: 'Shot the moon (−26)', onPick: () => undefined }}
      />,
    )
    expect(html).toContain('Shot the moon (−26)')
  })

  it('advertises no upper bonus when the host switched it off', () => {
    const state = seated('Ana', 'Bram')
    run(
      state,
      A.startGame(state, YAHTZEE, state.player_order, {
        ...configDefaults(YAHTZEE, 2),
        bonus_above_63: false,
      }),
    )
    const html = renderToStaticMarkup(<LedgerBoard state={state} game={state.active_game!} dispatch={() => undefined} />)
    expect(html).not.toContain('Upper bonus')
  })

  it('names a ledger cell for a screen reader', () => {
    const state = seated('Ana', 'Bram')
    run(state, A.startGame(state, GENERIC_ROUND_LEDGER, state.player_order))
    const game = state.active_game!
    run(state, A.setCell(state, game, state.player_order[0], 1, 120))
    const html = renderToStaticMarkup(<LedgerBoard state={state} game={game} dispatch={() => undefined} />)
    expect(html).toContain('aria-label="Ana, 1: 120"')
    expect(html).toContain('not scored')
  })
})

describe('television boards', () => {
  it('shows the bid, trick, round and total columns', () => {
    const { state, game } = ohHell()
    const [ana] = state.player_order
    run(state, A.setBid(state, game, ana, 2))
    run(state, A.setTricks(state, game, ana, 2))
    const html = renderToStaticMarkup(<WageringTv state={state} game={game} />)
    for (const heading of ['Player', 'Bid', 'Tricks', 'Round', 'Total']) {
      expect(html).toContain(heading)
    }
    expect(html).toContain('Ana Bo')
    // A made bid of 2 scores 10 + 2 under the classic preset.
    expect(html).toContain('12')
  })

  it('scales a life game into tiles', () => {
    const state = seated('Ana', 'Bram')
    run(state, A.startGame(state, MTG_COMMANDER, state.player_order))
    const html = renderToStaticMarkup(<TracksTv state={state} game={state.active_game!} />)
    expect(html).toContain('40')
    expect(html).toContain('Ana')
  })

  it('reads a track on the television the same way the phone does', () => {
    const state = seated('Ana', 'Bram')
    run(state, A.startGame(state, MTG_COMMANDER, state.player_order))
    const html = renderToStaticMarkup(<TracksTv state={state} game={state.active_game!} />)
    expect(html).toContain('Commander damage')
    expect(html).toContain('Poison')
  })

  it('badges a poison-out player on the television too', () => {
    const state = seated('Ana', 'Bram')
    run(state, A.startGame(state, MTG_COMMANDER, state.player_order))
    const game = state.active_game!
    run(state, A.setTrack(state, game, state.player_order[1], 'poison', 10))
    const html = renderToStaticMarkup(<TracksTv state={state} game={game} />)
    expect(html).toContain('out')
    expect(html).toContain('text-crimson')
  })

  it('keeps a ledger inside the last rounds', () => {
    const state = seated('Ana', 'Bram')
    run(state, A.startGame(state, GENERIC_ROUND_LEDGER, state.player_order))
    const html = renderToStaticMarkup(<LedgerTv state={state} game={state.active_game!} />)
    expect(html).toContain('Total')
    expect(html).toContain('Ana')
  })

  it('prints a category sheet as a television table', () => {
    const state = seated('Ana', 'Bram')
    run(state, A.startGame(state, WINGSPAN, state.player_order))
    const html = renderToStaticMarkup(<CategoryTv state={state} game={state.active_game!} />)
    expect(html).toContain('Total')
    expect(html).toContain('Ana')
    expect(html).toContain('eggs')
  })
})

describe('the little contracts', () => {
  it('never calls an unstarted connection offline', () => {
    expect(statusView('idle', 0, false).text).not.toContain('Offline')
    expect(statusView('offline', 2, false).text).toContain('queued')
  })

  it('refuses a fraction the field promised was whole', () => {
    const html = renderToStaticMarkup(
      <NumberSheet title="Round score" value={3.5} onSave={() => undefined} onDismiss={() => undefined} min={0} max={10} />,
    )
    expect(html).toContain('Enter a whole number')
    expect(html).toContain('disabled')
  })

  it('names what a counter value button opens', () => {
    const state = seated('Ana', 'Bram')
    run(state, A.startGame(state, MTG_COMMANDER, state.player_order))
    const html = renderToStaticMarkup(
      <CounterBoard state={state} game={state.active_game!} dispatch={() => undefined} />,
    )
    expect(html).toContain('aria-label="Ana Commander damage"')
  })

  it('keeps the tricks tab shut until every bid is in', () => {
    const { state, game } = ohHell()
    const html = renderToStaticMarkup(<WageringBoard state={state} game={game} dispatch={() => undefined} />)
    expect(html).toMatch(/disabled[^>]*>Tricks</)
  })

  it('ignores a seat with no roster row behind it', () => {
    const state = seated('Ana', 'Bram')
    // A partial or stale sync can leave an id in the order with no row to read.
    state.player_order.push('ghost')
    expect(() => renderToStaticMarkup(<RosterPanel state={state} dispatch={() => undefined} />)).not.toThrow()
    expect(() => renderToStaticMarkup(<GameSetup state={state} dispatch={() => undefined} />)).not.toThrow()
  })
})

describe('the parameterized counter', () => {
  it('offers the seat order the dealer chip will read', () => {
    const state = seated('Ana Bo', 'Bram Cai', 'Cyd Dee')
    const html = renderToStaticMarkup(<GameSetup state={state} dispatch={() => undefined} />)
    expect(html).toContain('Seat order is the dealing order')
    expect(html).toContain('aria-label="Move Ana Bo up a seat"')
    expect(html).toContain('aria-label="Move Cyd Dee down a seat"')
  })

  it('seats the shared counter instead of the players in a boss pool', () => {
    const state = seated('Ana', 'Bram')
    run(state, A.startGame(state, BOSS_POOL, state.player_order))
    const html = renderToStaticMarkup(
      <CounterBoard state={state} game={state.active_game!} dispatch={() => undefined} />,
    )
    expect(html).toContain('Boss')
    expect(html).toContain('100')
    expect(html).not.toContain('Ana')
  })

  it('names the boss on the television too', () => {
    const state = seated('Ana', 'Bram')
    run(state, A.startGame(state, BOSS_POOL, state.player_order, { ...configDefaults(BOSS_POOL, 2), boss_name: 'Dragon' }))
    const html = renderToStaticMarkup(<TracksTv state={state} game={state.active_game!} />)
    expect(html).toContain('Dragon')
    expect(html).not.toContain('Ana')
  })

  it('reads a reached target as reached, not as dead', () => {
    const state = seated('Ana', 'Bram')
    run(state, A.startGame(state, RACE_TO_TARGET, state.player_order))
    const game = state.active_game!
    run(state, A.setTrack(state, game, state.player_order[0], 'life', 100))
    const html = renderToStaticMarkup(<CounterBoard state={state} game={game} dispatch={() => undefined} />)
    expect(html).toContain('reached')
    expect(html).toContain('text-brass')
  })

  it('offers the tap amounts the game declared', () => {
    const state = seated('Ana', 'Bram')
    run(state, A.startGame(state, LIFE_COUNTER, state.player_order, { ...configDefaults(LIFE_COUNTER, 2), quick_deltas: '-1,1' }))
    const html = renderToStaticMarkup(
      <CounterBoard state={state} game={state.active_game!} dispatch={() => undefined} />,
    )
    expect(html).toContain('20')
    expect(html).not.toContain('\u221210')
  })
})

describe('table settings', () => {
  it('offers the three per-device toggles and says whose they are', () => {
    const html = renderToStaticMarkup(<TableSettings />)
    expect(html).toContain('Large targets')
    expect(html).toContain('Haptics')
    expect(html).toContain('Clock buzzer')
    expect(html).toContain('This phone only')
    expect(html).toContain('reduced motion')
  })
})

describe('tournaments', () => {
  function draw() {
    const state = seated('Ana', 'Bram', 'Cy', 'Dov')
    const ids = state.player_order
    run(state, A.setBracket('single', ids, 0))
    return { state, ids }
  }

  it('offers the formats before a draw exists', () => {
    const state = seated('Ana', 'Bram')
    const html = renderToStaticMarkup(<BracketPanel state={state} dispatch={() => undefined} />)
    expect(html).toContain('Tournament')
    expect(html).toContain('Draw one')
  })

  it('renders the draw with its matches and a way to record a winner', () => {
    const { state } = draw()
    const html = renderToStaticMarkup(<BracketPanel state={state} dispatch={() => undefined} />)
    expect(html).toContain('Single elimination')
    expect(html).toContain('W1-0')
    expect(html).toContain('W2-0')
    expect(html).toContain(`aria-label="Record Ana as the winner of W1-0"`)
    expect(html).toContain('Play')
  })

  it('names the champion once the final is recorded', () => {
    const { state, ids } = draw()
    run(state, A.recordMatchResult('W1-0', ids[0]))
    run(state, A.recordMatchResult('W1-1', ids[1]))
    run(state, A.recordMatchResult('W2-0', ids[0]))
    const html = renderToStaticMarkup(<BracketPanel state={state} dispatch={() => undefined} />)
    expect(html).toContain('Champion: Ana')
  })

  it('shows the swiss standings', () => {
    const state = seated('Ana', 'Bram', 'Cy', 'Dov')
    run(state, A.setBracket('swiss', state.player_order, 3))
    const html = renderToStaticMarkup(<BracketPanel state={state} dispatch={() => undefined} />)
    expect(html).toContain('Swiss')
    expect(html).toContain('Standings')
    expect(html).toContain('S1-0')
  })
})

describe('cribbage', () => {
  function cribTable() {
    const state = seated('Ana', 'Bram')
    const ids = state.player_order
    run(state, A.startGame(state, CRIBBAGE, ids, configDefaults(CRIBBAGE, 2)))
    const game = state.active_game!
    run(state, A.bumpTrack(state, ids[0], 'points', 121))
    run(state, A.bumpTrack(state, ids[1], 'points', 70))
    return { state, game, ids }
  }

  it('draws the board, the lines, the crib and the skunk', () => {
    const { state, game } = cribTable()
    const html = renderToStaticMarkup(<CounterBoard state={state} game={game} dispatch={() => undefined} />)
    expect(html).toContain('Pegging board')
    expect(html).toContain('61 · 91 · 121')
    expect(html).toContain('crib')
    expect(html).toContain('Skunk')
    expect(html).toContain('121')
    expect(html).toContain('Pass the deal')
  })

  it('offers the pegging jumps', () => {
    const { state, game } = cribTable()
    const html = renderToStaticMarkup(<CounterBoard state={state} game={game} dispatch={() => undefined} />)
    expect(html).toContain('aria-label="Ana peg 6"')
  })

  it('reads at television distance', () => {
    const { state, game } = cribTable()
    const html = renderToStaticMarkup(<CribbageTv state={state} game={game} />)
    expect(html).toContain('Cribbage')
    expect(html).toContain('to 121')
    expect(html).toContain('Skunk')
    expect(html).toContain('text-8xl')
  })
})

describe('clocks', () => {
  function chessTable() {
    const state = seated('Ana', 'Bram')
    const ids = state.player_order
    run(state, A.startGame(state, CHESS, ids, configDefaults(CHESS, 2)))
    const game = state.active_game!
    for (const action of A.armClocks(game)) run(state, action)
    return { state, game, ids }
  }

  it('shows both seats, the picker and the mute toggle', () => {
    const { state, game } = chessTable()
    const html = renderToStaticMarkup(<TimerPanel state={state} game={game} dispatch={() => undefined} />)
    expect(html).toContain('Ana')
    expect(html).toContain('Bram')
    expect(html).toContain('5:00')
    expect(html).toContain('Pick first player')
    expect(html).toContain('Mute')
  })

  it('marks the running seat and the expired one', () => {
    const { state, game, ids } = chessTable()
    run(state, A.startClock(game, ids[0], Date.now() - 400000))
    const html = renderToStaticMarkup(<TimerPanel state={state} game={state.active_game!} dispatch={() => undefined} />)
    expect(html).toContain('running — tap to pass')
    expect(html).toContain('text-crimson')
  })

  it('puts the clocks on the television', () => {
    const { state, game } = chessTable()
    const html = renderToStaticMarkup(<TimerTv state={state} game={game} />)
    expect(html).toContain('5:00')
    expect(html).toContain('Ana')
  })

  it('renders nothing when the game asked for no clocks', () => {
    const state = seated('Ana', 'Bram')
    run(state, A.startGame(state, OHHELL, state.player_order))
    const html = renderToStaticMarkup(
      <TimerPanel state={state} game={state.active_game!} dispatch={() => undefined} />,
    )
    expect(html).toBe('')
  })
})

describe('the bank', () => {
  function pokerTable(): { state: RoomState; game: NonNullable<RoomState['active_game']> } {
    const state = seated('Ana', 'Bram', 'Cy')
    const ids = state.player_order
    run(state, A.startGame(state, POKER, ids, configDefaults(POKER, 3)))
    const game = state.active_game!
    for (const id of ids) run(state, A.buyIn(state, id, 100))
    run(state, A.bet(state, game, ids[0], 40))
    run(state, A.bet(state, game, ids[1], 40))
    run(state, A.fold(state, game, ids[2]))
    return { state, game }
  }

  it('shows the chips, the pot and the settlement', () => {
    const { state, game } = pokerTable()
    const html = renderToStaticMarkup(<BankBoard state={state} game={game} dispatch={() => undefined} />)
    expect(html).toContain('Hand 1')
    expect(html).toContain('Pot 80')
    expect(html).toContain('Settle up')
    expect(html).toContain('Post blinds')
    expect(html).toContain('folded')
    expect(html).toContain('100')
  })

  it('refuses a rebuy while chips are in the middle, and says why', () => {
    const { state, game } = pokerTable()
    const html = renderToStaticMarkup(<BankBoard state={state} game={game} dispatch={() => undefined} />)
    expect(html).toContain('Rebuy waits for the pot to be awarded.')
  })

  it('offers the pots with the players who can win them, and awards them once', () => {
    const { state, game } = pokerTable()
    const ids = state.player_order
    run(state, A.bet(state, game, ids[0], 60))
    const html = renderToStaticMarkup(<BankBoard state={state} game={game} dispatch={() => undefined} />)
    expect(html).toContain('Pots')
    expect(html).toContain('Award pots')
  })

  it('a paid-out pot offers no second award', () => {
    const { state, game } = pokerTable()
    const view = bankView(game)
    for (const action of A.awardPot(state, view.hand, potAwards(game, view))) run(state, action)
    const html = renderToStaticMarkup(<BankBoard state={state} game={state.active_game!} dispatch={() => undefined} />)
    expect(html).toContain('Paid out')
    expect(html).toContain('disabled')
  })

  it('refuses a second posting of the blinds in the same hand', () => {
    const { state, game } = pokerTable()
    const html = renderToStaticMarkup(<BankBoard state={state} game={game} dispatch={() => undefined} />)
    expect(html).toContain('Post blinds')
    expect(A.postBlinds(state, game)).toHaveLength(0)
  })

  it('puts the stacks and the settlement on the television', () => {
    const { state, game } = pokerTable()
    const html = renderToStaticMarkup(<BankTv state={state} game={game} />)
    expect(html).toContain('Hand 1')
    expect(html).toContain('Pot 80')
    expect(html).toContain('Ana')
  })

  it('a board-game bank offers transfers and allows a negative stack', () => {
    const state = seated('Ana', 'Bram')
    const ids = state.player_order
    run(state, A.startGame(state, BANK, ids, configDefaults(BANK, 2)))
    const game = state.active_game!
    for (const id of ids) run(state, A.buyIn(state, id, 100))
    for (const action of A.transfer(state, ids[0], ids[1], 250)) run(state, action)
    const html = renderToStaticMarkup(<BankBoard state={state} game={game} dispatch={() => undefined} />)
    expect(html).toContain('Transfer')
    expect(html).toContain('-150')
    expect(html).not.toContain('Post blinds')
  })
})

describe('the configurable game', () => {
  it('renders the toggle groups and the save action', () => {
    const state = seated('Ana', 'Bram')
    const html = renderToStaticMarkup(<GameSetup state={state} dispatch={() => undefined} />)
    expect(html).toContain('Scoring mode')
    expect(html).toContain('Play in teams')
    expect(html).toContain('Rotate the dealer')
    expect(html).toContain('Save as template')
  })

  it('lists the room presets and the starter pack', () => {
    const state = seated('Ana', 'Bram')
    run(state, A.savePreset('House Rummy', 'round_ledger', { scoring_mode: 'round_ledger', game_title: 'House Rummy' }))
    const html = renderToStaticMarkup(<GameSetup state={state} dispatch={() => undefined} />)
    expect(html).toContain('House Rummy')
    expect(html).toContain('Starter games')
    expect(html).toContain('Mexican Train')
    expect(html).toContain('aria-label="Delete House Rummy"')
  })

  it('starts a preset as a generic game', () => {
    const state = seated('Ana', 'Bram')
    const preset = starterByName('Golf')!
    run(state, A.startGame(state, genericTemplate(preset.config), state.player_order, preset.config))
    const game = state.active_game!
    expect(game.template_id).toBe('generic')
    expect(game.title).toBe('Golf')
    const html = renderToStaticMarkup(<LedgerBoard state={state} game={game} dispatch={() => undefined} />)
    expect(html).toContain('Lowest total wins')
    expect(html).toContain('All 9 rounds are on the sheet.')
  })
})

describe('partnerships', () => {
  const teams = [
    { id: 't_north', name: 'North', color: 'navy', members: ['p_ana', 'p_cy'] },
    { id: 't_south', name: 'South', color: 'ochre', members: ['p_bram', 'p_dov'] },
  ]

  function four(): RoomState {
    const state = newRoomState('K7M9')
    for (const [id, name] of [['p_ana', 'Ana'], ['p_bram', 'Bram'], ['p_cy', 'Cy'], ['p_dov', 'Dov']]) {
      applyEvent(state, {
        event_id: `01JTEAM${id}`,
        room_code: 'K7M9',
        seq: 0,
        actor_id: 'cli_me',
        type: 'PLAYER_UPSERT',
        payload: { player: { id, name, color: 'navy', active: true } },
      })
    }
    return state
  }

  it('seats the teams on the ledger board and offers the deal', () => {
    const state = four()
    run(state, A.startGame(state, EUCHRE, state.player_order, { ...configDefaults(EUCHRE, 4), teams }))
    const game = state.active_game!
    run(state, A.setCell(state, game, 't_north', 1, 4))
    const html = renderToStaticMarkup(<LedgerBoard state={state} game={game} dispatch={() => undefined} />)
    expect(html).toContain('North')
    expect(html).toContain('South')
    expect(html).toContain('Pass the deal')
    expect(html).toContain('aria-label="North, 1: 4"')
  })

  it('shows the partnership totals and the bags they carry', () => {
    const state = four()
    run(state, A.startGame(state, SPADES, state.player_order, { ...configDefaults(SPADES, 4), teams }))
    const game = state.active_game!
    for (const id of state.player_order) run(state, A.setBid(state, game, id, 1))
    run(state, A.setPhase(game, 'scoring'))
    for (const id of state.player_order) run(state, A.setTricks(state, game, id, id === 'p_ana' ? 6 : 1))
    const html = renderToStaticMarkup(<WageringBoard state={state} game={game} dispatch={() => undefined} />)
    expect(html).toContain('North')
    expect(html).toContain('bags')
    // The bid sheet still belongs to the players: a bid is personal.
    expect(html).toContain('Ana')
  })

  it('names the teams on the television too', () => {
    const state = four()
    run(state, A.startGame(state, EUCHRE, state.player_order, { ...configDefaults(EUCHRE, 4), teams }))
    const html = renderToStaticMarkup(<LedgerTv state={state} game={state.active_game!} />)
    expect(html).toContain('North')
    expect(html).toContain('South')
  })

  it('offers the team editor with a default split', () => {
    const state = four()
    const html = renderToStaticMarkup(
      <TeamSetup
        state={state}
        seats={state.player_order}
        participants={state.player_order}
        teams={defaultTeams(state.player_order)}
        onChange={() => undefined}
      />,
    )
    expect(html).toContain('Team 1')
    expect(html).toContain('Add team')
    expect(html).toContain('Ana')
  })
})
