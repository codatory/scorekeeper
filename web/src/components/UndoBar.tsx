/**
 * One-tap undo for the last local action. It floats above the board rather than
 * sitting in a menu, because a mis-tap is discovered a second later, not when
 * someone opens a drawer.
 */
export function UndoBar({ label, onUndo }: { label: string | null; onUndo: () => void }) {
  if (!label) return null
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex justify-center p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      <button
        type="button"
        className="btn pointer-events-auto shadow-[var(--shadow)]"
        onClick={onUndo}
      >
        <span aria-hidden="true">&#8634;</span>
        Undo {label}
      </button>
    </div>
  )
}
