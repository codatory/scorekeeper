// The team editor: partnerships for a game that scores the team.
//
// Membership is config, so this is setup-time state only -- nothing here is an
// event until the game starts. Tapping a player moves them to that team (and off
// any other), which is what keeps "one player, one team" true by construction
// rather than by a validation message the host has to interpret.

import type { RoomState, Team } from '../domain/types'
import { PLAYER_COLORS } from '../lib/colors'
import { teamSetupProblem } from '../elements/teams'
import { cx } from '../lib/cx'
import { Button, Field, PlayerToken, Select, TextInput } from './ui'

export function TeamSetup({
  state,
  seats,
  participants,
  teams,
  onChange,
}: {
  state: RoomState
  /** Every seated player, in dealing order, whether or not they are in this game. */
  seats: string[]
  /** Who is actually starting: the set the composition is validated against. */
  participants: string[]
  teams: Team[]
  onChange: (teams: Team[]) => void
}) {
  const problem = teamSetupProblem(teams, participants)

  const assign = (teamId: string, playerId: string) => {
    const already = teams.find((team) => team.id === teamId)?.members.includes(playerId)
    onChange(
      teams.map((team) => {
        const without = team.members.filter((id) => id !== playerId)
        if (team.id !== teamId) return { ...team, members: without }
        return { ...team, members: already ? without : [...without, playerId] }
      }),
    )
  }

  const patch = (teamId: string, fields: Partial<Team>) =>
    onChange(teams.map((team) => (team.id === teamId ? { ...team, ...fields } : team)))

  const addTeam = () => {
    // The first free id, not the count: removing a middle team would otherwise
    // hand the new one an id that is already taken, and two teams sharing a key
    // would write each other's scores.
    let n = 1
    while (teams.some((team) => team.id === `t_${n}`)) n += 1
    onChange([
      ...teams,
      { id: `t_${n}`, name: `Team ${n}`, color: PLAYER_COLORS[teams.length % PLAYER_COLORS.length], members: [] },
    ])
  }

  return (
    <div className="card flex flex-col gap-3 p-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="display text-lg">Teams</h3>
        <Button size="sm" disabled={teams.length >= 8} onClick={addTeam}>
          Add team
        </Button>
      </div>

      {teams.map((team) => (
        <div key={team.id} className="flex flex-col gap-2 rounded-xl border border-rule p-2">
          <div className="grid gap-2 sm:grid-cols-[1fr_auto_auto]">
            <Field label="Name">
              <TextInput value={team.name} onChange={(event) => patch(team.id, { name: event.target.value })} />
            </Field>
            <Field label="Colour">
              <Select value={team.color} onChange={(event) => patch(team.id, { color: event.target.value })}>
                {PLAYER_COLORS.map((color) => (
                  <option key={color} value={color}>
                    {color}
                  </option>
                ))}
              </Select>
            </Field>
            <div className="flex items-end">
              <Button
                size="sm"
                variant="quiet"
                disabled={teams.length <= 2}
                aria-label={`Remove ${team.name}`}
                onClick={() => onChange(teams.filter((candidate) => candidate.id !== team.id))}
              >
                Remove
              </Button>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {seats.map((id) => {
              const player = state.roster[id]
              if (!player) return null
              const mine = team.members.includes(id)
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={mine}
                  onClick={() => assign(team.id, id)}
                  className={cx('chip tap gap-2 px-3', !mine && 'opacity-45')}
                >
                  <PlayerToken name={player.name} color={player.color} />
                  {player.name}
                </button>
              )
            })}
          </div>
        </div>
      ))}

      {problem ? <p className="text-sm text-crimson">{problem}</p> : null}
    </div>
  )
}
