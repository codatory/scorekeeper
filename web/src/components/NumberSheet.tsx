import { useState } from 'react'
import { Button, Modal } from './ui'

/**
 * The whole-number contract, shared with any other numeric entry: Number() would
 * happily take 3.5, 1e3 or 0x10 and write one of them into a score.
 */
export function wholeNumber(text: string): number | null {
  const trimmed = text.trim()
  return /^-?\d+$/.test(trimmed) ? Number(trimmed) : null
}

/**
 * Exact numeric entry. A rummy round is 87 and a Wingspan category is 43, so a
 * stepper alone would be torture; this is a big field plus the handful of jumps
 * a hand actually reaches for.
 */
export function NumberSheet({
  title,
  subtitle,
  value,
  onSave,
  onClear,
  onDismiss,
  min = Number.MIN_SAFE_INTEGER,
  max = Number.MAX_SAFE_INTEGER,
  quick = [1, 5, 10],
  allowClear = true,
  action,
}: {
  title: string
  subtitle?: string
  /** null means "nothing entered yet". */
  value: number | null
  onSave: (value: number) => void
  onClear?: () => void
  /** Closes the sheet; the parent owns whether it is open. */
  onDismiss: () => void
  min?: number
  max?: number
  quick?: number[]
  allowClear?: boolean
  /** One game-specific write the sheet offers alongside exact entry, e.g. a moon. */
  action?: { label: string; onPick: () => void }
}) {
  const [text, setText] = useState(value === null ? '' : String(value))
  const trimmed = text.trim()
  const parsed = wholeNumber(text)
  const valid = parsed !== null && parsed >= min && parsed <= max
  const clamp = (n: number) => Math.min(max, Math.max(min, n))
  // The jumps belong to the caller; dedupe so two equal steps cannot collide on a key.
  const steps = [...new Set(quick)]

  const bump = (delta: number) => {
    // An out-of-range typed value steps from where it is, not from 0: a player
    // mid-edit should not lose what they typed to a stepper tap. Garbage (or
    // nothing) steps from 0.
    const base = parsed !== null ? clamp(parsed) : 0
    setText(String(clamp(base + delta)))
  }

  return (
    <Modal
      title={title}
      onClose={onDismiss}
      footer={
        <>
          {allowClear && onClear ? (
            <Button
              variant="danger"
              className="flex-1"
              onClick={() => {
                onClear()
                onDismiss()
              }}
            >
              Clear
            </Button>
          ) : null}
          <Button
            variant="primary"
            className="flex-1"
            disabled={!valid}
            onClick={() => {
              if (parsed !== null) onSave(parsed)
              onDismiss()
            }}
          >
            Save
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {subtitle ? <p className="text-sm text-muted">{subtitle}</p> : null}
        <input
          className="field num text-center text-4xl font-semibold"
          inputMode="numeric"
          autoFocus
          value={text}
          onChange={(event) => setText(event.target.value)}
          aria-label={title}
        />
        {!valid && trimmed !== '' ? (
          <p className="text-sm text-crimson">
            {parsed === null ? 'Enter a whole number.' : `Enter a whole number between ${min} and ${max}.`}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-1.5">
          {[...steps].reverse().map((n) => (
            <Button key={`p${n}`} className="num min-w-12 flex-1" onClick={() => bump(n)}>
              +{n}
            </Button>
          ))}
          {steps.map((n) => (
            <Button key={`m${n}`} className="num min-w-12 flex-1" onClick={() => bump(-n)}>
              &#8722;{n}
            </Button>
          ))}
        </div>
        {/* Below the steppers and full width, so a game-specific write does not
            read as just another jump and is not hit by mistake. */}
        {action ? (
          <Button
            className="w-full"
            onClick={() => {
              action.onPick()
              onDismiss()
            }}
          >
            {action.label}
          </Button>
        ) : null}
      </div>
    </Modal>
  )
}
