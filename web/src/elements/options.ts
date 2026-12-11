// The setup-form vocabulary an element contributes.
//
// Lives here rather than in templates so an element can declare its own options
// without importing the catalog that composes it -- the dependency runs
// templates -> elements, never back.

export type TemplateOption =
  | { kind: 'toggle'; key: string; label: string; default: boolean; hint?: string }
  | {
      kind: 'select'
      key: string
      label: string
      default: string
      choices: readonly { value: string; label: string }[]
      hint?: string
    }
  | {
      kind: 'number'
      key: string
      label: string
      default: number
      min?: number
      max?: number
      hint?: string
    }
  | { kind: 'text'; key: string; label: string; default: string; hint?: string }

/** A number option with the key and label fixed by the element, bounds by the game. */
export function numberOption(
  key: string,
  label: string,
  def: number,
  min: number,
  max: number,
  hint?: string,
): TemplateOption {
  const option: Extract<TemplateOption, { kind: 'number' }> = { kind: 'number', key, label, default: def, min, max }
  if (hint !== undefined) option.hint = hint
  return option
}

export function toggleOption(key: string, label: string, def: boolean, hint?: string): TemplateOption {
  const option: Extract<TemplateOption, { kind: 'toggle' }> = { kind: 'toggle', key, label, default: def }
  if (hint !== undefined) option.hint = hint
  return option
}

export function selectOption(
  key: string,
  label: string,
  def: string,
  choices: readonly { value: string; label: string }[],
  hint?: string,
): TemplateOption {
  const option: Extract<TemplateOption, { kind: 'select' }> = { kind: 'select', key, label, default: def, choices }
  if (hint !== undefined) option.hint = hint
  return option
}

export function textOption(key: string, label: string, def: string, hint?: string): TemplateOption {
  const option: Extract<TemplateOption, { kind: 'text' }> = { kind: 'text', key, label, default: def }
  if (hint !== undefined) option.hint = hint
  return option
}
