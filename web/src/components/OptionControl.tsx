// The control for one declared setup option, so every form stays driven by the
// composition: the template picker, the configurable game's toggles and its
// parameter fields all render through here.

import type { TemplateOption } from '../elements/options'
import { cx } from '../lib/cx'
import { Select, TextInput } from './ui'

export function OptionControl({
  option,
  value,
  onChange,
}: {
  option: TemplateOption
  value: unknown
  onChange: (key: string, value: unknown) => void
}) {
  if (option.kind === 'select') {
    return (
      <Select value={String(value ?? option.default)} onChange={(event) => onChange(option.key, event.target.value)}>
        {option.choices.map((choice) => (
          <option key={choice.value} value={choice.value}>
            {choice.label}
          </option>
        ))}
      </Select>
    )
  }
  if (option.kind === 'toggle') {
    // The same fallback as the other kinds: a config that omits a key means "not
    // set", and the control must still show the option's declared default.
    const on = (value ?? option.default) === true
    return (
      <button
        type="button"
        aria-pressed={on}
        onClick={() => onChange(option.key, !on)}
        className={cx('field flex items-center justify-between', on && 'bg-accent text-accent-ink')}
      >
        <span>{on ? 'On' : 'Off'}</span>
        <span aria-hidden="true">{on ? '\u2713' : '\u2014'}</span>
      </button>
    )
  }
  const numOption = option.kind === 'number' ? option : null
  return (
    <TextInput
      inputMode={numOption ? 'numeric' : undefined}
      value={String(value ?? option.default)}
      onChange={(event) => onChange(option.key, event.target.value)}
      onBlur={
        numOption
          ? (event) => {
              // The stepper clamps; free typing does not. Coerce and clamp on
              // blur so the config that reaches GAME_STARTED carries the types
              // the Go decoder expects ('8' would be refused as a whole event)
              // and no out-of-range value the engine has to re-validate. Blur
              // fires before the save click, so the stored config is never raw.
              const parsed = Number(event.target.value.trim())
              if (!Number.isFinite(parsed)) {
                onChange(option.key, numOption.default)
                return
              }
              const min = numOption.min ?? Number.MIN_SAFE_INTEGER
              const max = numOption.max ?? Number.MAX_SAFE_INTEGER
              onChange(option.key, Math.min(max, Math.max(min, Math.trunc(parsed))))
            }
          : undefined
      }
    />
  )
}
