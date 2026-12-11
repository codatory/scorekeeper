import { Engines } from '../../domain/types'
import { BankBoard } from './BankBoard'
import { CategoryBoard } from './CategoryBoard'
import { CounterBoard } from './CounterBoard'
import { LedgerBoard } from './LedgerBoard'
import { WageringBoard } from './WageringBoard'
import type { BoardProps } from './types'

/**
 * One board per engine kind. Freeform shares the round ledger, which is the whole
 * point of the split: the engine describes the shape of the data, not the game.
 * Each board is a shell over element widgets, so a new template needs no screen.
 */
export function EngineView(props: BoardProps) {
  switch (props.game.engine) {
    case Engines.BidAndTrick:
      return <WageringBoard {...props} />
    case Engines.LiveCounter:
      return <CounterBoard {...props} />
    case Engines.CategoryTally:
      return <CategoryBoard {...props} />
    case Engines.Bank:
      return <BankBoard {...props} />
    default:
      return <LedgerBoard {...props} />
  }
}
