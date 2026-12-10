import { useTheme } from '../state/useTheme'
import { Button } from './ui'

/** What each theme calls the one it would switch you to. */
const SWITCH_TO = {
  light: { compact: '\u263e', full: 'Felt' },
  felt: { compact: '\u2600', full: 'Scorepad' },
} as const

/**
 * Scorepad Light and Card Table Felt, one toggle. The label names the theme you
 * are about to switch *to*, which is what a host squinting at a phone decides on.
 */
export function ThemeToggle({ compact = false }: { compact?: boolean }) {
  const { theme, toggle } = useTheme()
  const label = compact ? SWITCH_TO[theme].compact : SWITCH_TO[theme].full
  return (
    <Button
      size="sm"
      variant="quiet"
      onClick={toggle}
      title="Switch table theme"
      // The glyph alone is not an accessible name: a screen reader would
      // announce a symbol instead of the action.
      aria-label={`Switch table theme to ${SWITCH_TO[theme].full}`}
    >
      {label}
    </Button>
  )
}
