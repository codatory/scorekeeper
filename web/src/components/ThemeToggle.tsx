import { useTheme } from '../state/useTheme'
import { Button } from './ui'

/**
 * Scorepad Light and Card Table Felt, one toggle. The label names the theme you
 * are about to switch *to*, which is what a host squinting at a phone decides on.
 */
export function ThemeToggle({ compact = false }: { compact?: boolean }) {
  const { theme, toggle } = useTheme()
  return (
    <Button size="sm" variant="quiet" onClick={toggle} title="Switch table theme">
      {compact ? (theme === 'felt' ? '\u2600' : '\u263e') : theme === 'felt' ? 'Scorepad' : 'Felt'}
    </Button>
  )
}
