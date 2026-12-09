import { useState } from 'react'
import { Button, Modal } from './ui'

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
}) {
  const [text, setText] = useState(value == null ? '' : String(value))
  const parsed = text.trim() === '' ? null : Number(text)
  const valid = parsed != null && Number.isFinite(parsed) && parsed >= min && parsed <= max
  const clamp = (n: number) => Math.min(max, Math.max(min, n))

  const bump = (delta: number) => {
    const next = clamp((valid ? (parsed as number) : 0) + delta)
    setText(String(next))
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
              if (valid) onSave(parsed as number)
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
        {!valid && text.trim() !== '' ? <p className="text-sm text-crimson">Enter a whole number.</p> : null}
        <div className="grid grid-cols-6 gap-1.5">
          {[...quick].reverse().map((n) => (
            <Button key={`p${n}`} className="num" onClick={() => bump(n)}>
              +{n}
            </Button>
          ))}
          {quick.map((n) => (
            <Button key={`m${n}`} className="num" onClick={() => bump(-n)}>
              &#8722;{n}
            </Button>
          ))}
        </div>
      </div>
    </Modal>
  )
}
