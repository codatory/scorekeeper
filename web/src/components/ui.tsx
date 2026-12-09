// Shared primitives. Everything here is theme-agnostic: colour comes from the
// semantic tokens in styles.css, so a component cannot drift between Scorepad
// Light and Card Table Felt.

import {
  ButtonHTMLAttributes,
  CSSProperties,
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
  useEffect,
  useMemo,
} from 'react'
import { create } from 'qrcode'
import { PLAYER_COLORS } from '../templates'
import { initials } from '../lib/format'
import { cx } from '../lib/cx'

export function Button({
  variant = 'default',
  size = 'md',
  className,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'default' | 'primary' | 'danger' | 'quiet'
  size?: 'sm' | 'md'
}) {
  return (
    <button
      className={cx(
        'btn',
        variant === 'primary' && 'btn-primary',
        variant === 'danger' && 'btn-danger',
        variant === 'quiet' && 'btn-quiet',
        size === 'sm' && 'btn-sm',
        className,
      )}
      {...rest}
    />
  )
}

export function Card({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cx('card', className)}>{children}</div>
}

export function Pill({ className, children }: { className?: string; children: ReactNode }) {
  return <span className={cx('pill', className)}>{children}</span>
}

export function Field({
  label,
  hint,
  children,
}: {
  label: string
  hint?: string
  children: ReactNode
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium text-muted">{label}</span>
      {children}
      {hint ? <span className="mt-1 block text-xs text-muted">{hint}</span> : null}
    </label>
  )
}

export function TextInput({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cx('field', className)} {...rest} />
}

export function Select({ className, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={cx('field', className)} {...rest} />
}

/** Two or three mutually exclusive choices, used for phases and themes. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  className,
}: {
  value: T
  options: readonly { value: T; label: string }[]
  onChange: (value: T) => void
  className?: string
}) {
  return (
    <div className={cx('inline-flex rounded-xl border border-rule bg-surface p-1', className)} role="group">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className={cx(
            'min-h-11 flex-1 rounded-lg px-3 text-sm font-medium',
            option.value === value ? 'bg-accent text-accent-ink' : 'text-muted',
          )}
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

/** Big +/- control for counters. Both buttons clear the 44px minimum. */
export function Stepper({
  value,
  onChange,
  min = Number.MIN_SAFE_INTEGER,
  max = Number.MAX_SAFE_INTEGER,
  step = 1,
  disabled,
  label,
}: {
  value: number
  onChange: (value: number) => void
  min?: number
  max?: number
  step?: number
  disabled?: boolean
  label: string
}) {
  const clamp = (next: number) => Math.min(max, Math.max(min, next))
  return (
    <div className="flex items-center gap-2">
      <Button className="tap" disabled={disabled || value <= min} onClick={() => onChange(clamp(value - step))} aria-label={`Decrease ${label}`}>
        &#8722;
      </Button>
      <output className="num min-w-14 text-center text-2xl font-semibold">{value}</output>
      <Button className="tap" disabled={disabled || value >= max} onClick={() => onChange(clamp(value + step))} aria-label={`Increase ${label}`}>
        +
      </Button>
    </div>
  )
}

/**
 * A row of tappable numbers. For bids this beats a stepper outright: with a
 * hand of seven cards, the bid is one tap instead of seven.
 */
export function NumberGrid({
  max,
  value,
  onPick,
  disabled,
  columns = 7,
}: {
  max: number
  value: number | null
  onPick: (value: number) => void
  disabled?: boolean
  columns?: number
}) {
  const cells = []
  for (let n = 0; n <= max; n++) {
    const selected = value === n
    cells.push(
      <button
        key={n}
        type="button"
        disabled={disabled}
        aria-pressed={selected}
        onClick={() => onPick(n)}
        className={cx(
          'num tap rounded-lg border text-lg font-semibold',
          selected ? 'border-transparent bg-accent text-accent-ink' : 'border-rule bg-surface',
        )}
      >
        {n}
      </button>,
    )
  }
  return (
    <div className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${Math.min(columns, max + 1)}, minmax(0, 1fr))` }}>
      {cells}
    </div>
  )
}

/** Resolves a template colour token to its theme-aware CSS variable. */
export function tokenStyle(color?: string): CSSProperties {
  const name = color && (PLAYER_COLORS as readonly string[]).includes(color) ? color : 'slate'
  return { backgroundColor: `var(--p-${name})` }
}

export function PlayerToken({
  name,
  color,
  large,
  ring,
}: {
  name: string
  color?: string
  large?: boolean
  ring?: boolean
}) {
  return (
    <span className={cx('token', large && 'token-lg', ring && 'leader-ring')} style={tokenStyle(color)} aria-hidden="true">
      {initials(name)}
    </span>
  )
}

export function DealerChip({ title = 'Dealer' }: { title?: string }) {
  return (
    <span className="dealer-chip" title={title} aria-label={title}>
      D
    </span>
  )
}

/**
 * Client-side SVG QR: no canvas, no network, and it scales to a TV or shrinks
 * into a corner badge without blurring.
 */
export function Qr({ value, className, dark = 'currentColor' }: { value: string; className?: string; dark?: string }) {
  const qr = useMemo(() => {
    try {
      return create(value, { errorCorrectionLevel: 'M' })
    } catch {
      return null
    }
  }, [value])
  if (!qr) return null
  const size = qr.modules.size
  let path = ''
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (qr.modules.data[y * size + x]) path += `M${x} ${y}h1v1h-1z`
    }
  }
  return (
    <svg
      viewBox={`-1 -1 ${size + 2} ${size + 2}`}
      className={className}
      shapeRendering="crispEdges"
      role="img"
      aria-label={`QR code for ${value}`}
    >
      <path d={path} fill={dark} />
    </svg>
  )
}

/**
 * Bottom sheet on a phone, centred card on a desktop. Escape and the scrim both
 * close it, and the page behind stops scrolling so a long roster cannot push the
 * sheet off screen.
 */
export function Modal({
  title,
  onClose,
  children,
  footer,
}: {
  title: string
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    document.addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = previous
      document.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label={title}>
      <button type="button" className="scrim absolute inset-0 w-full cursor-default" aria-label="Close" onClick={onClose} />
      <div className="card relative max-h-[88dvh] w-full overflow-y-auto rounded-b-none rounded-t-2xl p-4 sm:max-w-lg sm:rounded-2xl">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 className="display text-xl">{title}</h2>
          <Button variant="quiet" size="sm" onClick={onClose}>
            Close
          </Button>
        </div>
        {children}
        {footer ? <div className="mt-4 flex gap-2">{footer}</div> : null}
      </div>
    </div>
  )
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="card flex flex-col items-center gap-2 p-6 text-center">
      <h2 className="display text-xl">{title}</h2>
      <div className="max-w-sm text-sm text-muted">{children}</div>
    </div>
  )
}
