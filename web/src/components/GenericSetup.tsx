// The configurable game's toggle groups. The parameter fields below them come
// from the composition the toggles select, so this screen never offers a rule
// the chosen scoring mode cannot honour.

import { GENERIC_TOGGLES } from '../elements/generic'
import { Field } from './ui'
import { OptionControl } from './OptionControl'

export function GenericToggles({
  raw,
  setOption,
}: {
  /** The unsanitized form state: a toggle that is off still has to render Off. */
  raw: Record<string, unknown>
  setOption: (key: string, value: unknown) => void
}) {
  return (
    <div className="flex flex-col gap-3">
      {GENERIC_TOGGLES.map((group) => (
        <div key={group.group}>
          <h4 className="mb-1 text-sm font-medium text-muted">{group.group}</h4>
          <div className="grid gap-3 sm:grid-cols-2">
            {group.options.map((option) => (
              <Field key={option.key} label={option.label} hint={option.hint}>
                <OptionControl option={option} value={raw[option.key]} onChange={setOption} />
              </Field>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}
