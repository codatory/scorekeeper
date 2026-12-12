// The table phone's own settings: bigger targets, a tick per tap, a buzzer at
// zero. Per device, not per room -- muting your phone must not silence the table,
// and enlarging your targets must not resize anybody else's board.

import { useTablePrefs } from '../state/useTablePrefs'
import { hapticTick } from '../lib/haptics'
import { Button } from './ui'

function Row({
  label,
  hint,
  on,
  onToggle,
}: {
  label: string
  hint: string
  on: boolean
  onToggle: () => void
}) {
  return (
    <div className="ruled flex items-center gap-3 py-2 last:border-b-0">
      <span className="min-w-0 flex-1">
        <span className="block font-medium">{label}</span>
        <span className="block text-xs text-muted">{hint}</span>
      </span>
      <Button size="sm" aria-pressed={on} onClick={onToggle}>
        {on ? 'On' : 'Off'}
      </Button>
    </div>
  )
}

export function TableSettings() {
  const prefs = useTablePrefs()
  return (
    <div className="flex flex-col gap-1">
      <p className="mb-1 text-sm text-muted">
        This phone only. The table's game, roster and scores are shared; these are not.
      </p>
      <Row
        label="Large targets"
        hint="Bigger buttons and tiles, for a phone held at arm's length."
        on={prefs.largeTargets}
        onToggle={() => prefs.set({ largeTargets: !prefs.largeTargets })}
      />
      <Row
        label="Haptics"
        hint="A short tick per tap. Off if the device asks for reduced motion."
        on={prefs.haptics}
        onToggle={() => {
          const next = !prefs.haptics
          prefs.set({ haptics: next })
          // Feel the setting you just turned on, rather than wondering whether it
          // worked until the next score tap.
          if (next) hapticTick()
        }}
      />
      <Row
        label="Clock buzzer"
        hint="A buzz when a clock runs out. The flash still fires when muted."
        on={prefs.sound}
        onToggle={() => prefs.set({ sound: !prefs.sound })}
      />
    </div>
  )
}
