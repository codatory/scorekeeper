import { useEffect, useState } from 'react'
import { MILITARY_CATEGORY, categoryTallyView, militaryTokens } from '../../elements/categories'
import { bumpTrack } from '../../state/actions'
import { PlayerToken } from '../ui'
import { NumberSheet } from '../NumberSheet'
import { entityColor, entityName } from '../roster'
import { CategorySheet, categoryCell, categoryLabel } from '../elements/Categories'
import type { BoardProps } from './types'

/**
 * End-of-game sheet for the engine-building games. A thin shell over the
 * category widget the television shares.
 */
export function CategoryBoard({ state, game, dispatch, readOnly }: BoardProps) {
  const view = categoryTallyView(game)
  const [editing, setEditing] = useState<{ player: string; category: string } | null>(null)
  const valueOf = (player: string, category: string) =>
    categoryCell(view.rows.find((row) => row.player_id === player), category)
  // The declared ages decide which conflict tokens the military entry offers.
  const tokens = editing && editing.category === MILITARY_CATEGORY ? militaryTokens(game.config) : []

  // A board that turns read-only under an open editor (the game moved on, a
  // phone became a spectator) must not keep a sheet that can still dispatch.
  useEffect(() => {
    if (readOnly) setEditing(null)
  }, [readOnly])

  if (view.categories.length === 0) {
    return <p className="text-sm text-muted">This template has no categories. Start it again with a category list.</p>
  }

  return (
    <div className="flex flex-col gap-3">
      <CategorySheet
        state={state}
        config={game.config}
        view={view}
        readOnly={readOnly}
        onCell={(player, category) => setEditing({ player, category })}
      />

      <div className="flex flex-wrap gap-2">
        {/* The legend names the columns the sheet actually shows, which are the
            partnerships in a team game. */}
        {view.rows.map((row) => (
          <span key={row.player_id} className="chip">
            <PlayerToken
              name={entityName(state, game.config, row.player_id)}
              color={entityColor(state, game.config, row.player_id)}
            />
            {entityName(state, game.config, row.player_id)}
          </span>
        ))}
      </div>

      {editing ? (
        <NumberSheet
          title={`${entityName(state, game.config, editing.player)} \u2014 ${categoryLabel(editing.category)}`}
          subtitle={tokens.length > 0 ? `Age conflicts: ${tokens.map((n) => `\u00b1${n}`).join(', ')}` : undefined}
          value={valueOf(editing.player, editing.category)}
          quick={tokens.length > 0 ? tokens : undefined}
          onDismiss={() => setEditing(null)}
          onSave={(value) => {
            const previous = valueOf(editing.player, editing.category)
            if (value !== previous) dispatch(bumpTrack(state, editing.player, editing.category, value - previous))
          }}
        />
      ) : null}
    </div>
  )
}
