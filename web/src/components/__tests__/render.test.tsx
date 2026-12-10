import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { applyEvent } from '../../domain/reduce'
import { RoomState, newRoomState } from '../../domain/types'
import { GENERIC_ROUND_LEDGER, MTG_COMMANDER, OHHELL, WINGSPAN } from '../../templates'
import * as A from '../../state/actions'
import { Home } from '../../pages/Home'
import { CategoryBoard } from '../engines/CategoryBoard'
import { CounterBoard } from '../engines/CounterBoard'
import { LedgerBoard } from '../engines/LedgerBoard'
import { OhHellBoard } from '../engines/OhHellBoard'
import { NumberSheet } from '../NumberSheet'
import { statusView } from '../StatusPill'
import { RosterPanel } from '../RosterPanel'
import { GameSetup } from '../GameSetup'
import { CounterTv, LedgerTv, OhHellTv } from '../../pages/Tv'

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
    const html = renderToStaticMarkup(<OhHellBoard state={state} game={game} dispatch={() => undefined} />)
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
    const html = renderToStaticMarkup(<OhHellBoard state={state} game={game} dispatch={() => undefined} />)
    expect(html).toContain('The Hook')
    expect(html).toContain('may not bid')
  })

  it('switches to the tricks phase', () => {
    const { state, game } = ohHell()
    const [ana, bram] = state.player_order
    run(state, A.setBid(state, game, ana, 1))
    run(state, A.setBid(state, game, bram, 2))
    run(state, A.setPhase(game, 'scoring'))
    const html = renderToStaticMarkup(<OhHellBoard state={state} game={game} dispatch={() => undefined} />)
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
})

describe('television boards', () => {
  it('shows the bid, trick, round and total columns', () => {
    const { state, game } = ohHell()
    const [ana] = state.player_order
    run(state, A.setBid(state, game, ana, 2))
    run(state, A.setTricks(state, game, ana, 2))
    const html = renderToStaticMarkup(<OhHellTv state={state} game={game} />)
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
    const html = renderToStaticMarkup(<CounterTv state={state} game={state.active_game!} />)
    expect(html).toContain('40')
    expect(html).toContain('Ana')
  })

  it('keeps a ledger inside the last rounds', () => {
    const state = seated('Ana', 'Bram')
    run(state, A.startGame(state, GENERIC_ROUND_LEDGER, state.player_order))
    const html = renderToStaticMarkup(<LedgerTv state={state} game={state.active_game!} />)
    expect(html).toContain('Total')
    expect(html).toContain('Ana')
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
    const html = renderToStaticMarkup(<OhHellBoard state={state} game={game} dispatch={() => undefined} />)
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
