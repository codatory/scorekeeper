import { Engines } from '../../domain/types'
import { CategoryBoard } from './CategoryBoard'
import { CounterBoard } from './CounterBoard'
import { LedgerBoard } from './LedgerBoard'
import { OhHellBoard } from './OhHellBoard'
import type { BoardProps } from './types'

/**
 * One board per engine kind. Freeform shares the round ledger, which is the whole
 * point of the split: the engine describes the shape of the data, not the game.
 */
export function EngineView(props: BoardProps) {
  switch (props.game.engine) {
    case Engines.BidAndTrick:
      return <OhHellBoard {...props} />
    case Engines.LiveCounter:
      return <CounterBoard {...props} />
    case Engines.CategoryTally:
      return <CategoryBoard {...props} />
    default:
      return <LedgerBoard {...props} />
  }
}
