// Shared primitives. Everything here is theme-agnostic: colour comes from the
// semantic tokens in styles.css, so a component cannot drift between Scorepad
// Light and Card Table Felt.

import {
  ButtonHTMLAttributes,
  CSSProperties,
  InputHTMLAttributes,
  ReactElement,
  ReactNode,
  SelectHTMLAttributes,
  useEffect,
  useMemo,
  useRef,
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
      // A bare <button> inside a <form> submits it, so the default is explicit.
      // Callers still override (the roster's Add button wants type="submit").
      type="button"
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
  // A counter can be handed a non-finite value by synced config, and NaN makes
  // every comparison below false: both arrows stay live and emit NaN.
  const safe = Number.isFinite(value) ? value : min
  const amount = Number.isFinite(step) && step > 0 ? step : 1
  const clamp = (next: number) => Math.min(max, Math.max(min, next))
  return (
    <div className="flex items-center gap-2">
      <Button className="tap" disabled={disabled || safe <= min} onClick={() => onChange(clamp(safe - amount))} aria-label={`Decrease ${label}`}>
        &#8722;
      </Button>
      <output className="num min-w-14 text-center text-2xl font-semibold">{safe}</output>
      <Button className="tap" disabled={disabled || safe >= max} onClick={() => onChange(clamp(safe + amount))} aria-label={`Increase ${label}`}>
        +
      </Button>
    </div>
  )
}

/** Hard ceiling on NumberGrid buttons: the synced template config is untyped. */
const MAX_GRID_CELLS = 512

/**
 * A row of tappable numbers. For bids this beats a stepper outright: with a
 * hand of seven cards, the bid is one tap instead of seven.
 */
export function NumberGrid({
  max,
  value,
  onPick,
  disabled,
  columns: requested = 7,
}: {
  max: number
  value: number | null
  onPick: (value: number) => void
  disabled?: boolean
  columns?: number
}) {
  // `max` comes from synced template config and is untyped on the wire: a huge
  // value would render millions of buttons and freeze the tab, and NaN would
  // render an empty grid whose repeat(NaN, ...) is invalid CSS. Clamp it once,
  // to a finite whole number inside a sane ceiling, and use it everywhere.
  const safeMax = Number.isFinite(max) ? Math.max(0, Math.min(Math.trunc(max), MAX_GRID_CELLS - 1)) : 0
  // A template could ask for a silly column count; repeat(0, ...) is invalid CSS
  // and the grid collapses, so keep it a whole number that fits the cells.
  const columns = Math.max(1, Math.min(Number.isFinite(requested) ? Math.trunc(requested) : 7, safeMax + 1))
  const cells: ReactElement[] = []
  for (let n = 0; n <= safeMax; n++) {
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
    <div className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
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
  // The initials are a printed disc, not a label: every call site puts the
  // player's name beside the token, so announcing both would read the name
  // twice. A token that ever stands alone needs a label instead of this.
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
      // A value too long to encode leaves the QR out and the printed code next
      // to it still works; the page must not go down with the picture.
      return null
    }
  }, [value])
  // The dense path is thousands of concatenations, so it is built once per code
  // rather than once per parent render.
  const { size, path } = useMemo(() => {
    if (!qr) return { size: 0, path: '' }
    const modules = qr.modules
    let out = ''
    for (let y = 0; y < modules.size; y++) {
      for (let x = 0; x < modules.size; x++) {
        if (modules.data[y * modules.size + x]) out += `M${x} ${y}h1v1h-1z`
      }
    }
    return { size: modules.size, path: out }
  }, [qr])
  if (!qr || size === 0) return null
  return (
    <svg
      viewBox={`-1 -1 ${size + 2} ${size + 2}`}
      className={className}
      shapeRendering="crispEdges"
      role="img"
      aria-label="QR code"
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
  const box = useRef<HTMLDivElement>(null)
  // onClose is nearly always an inline arrow, so the effect reads it through a
  // ref and runs once. Re-running it would re-read body.overflow, find it already
  // 'hidden', and leave the page locked after the last sheet closed.
  const close = useRef(onClose)
  // Writing the ref during render is a side effect React does not sanction: a
  // discarded or double render (StrictMode, concurrent interruption) could
  // overwrite the ref outside the render it belongs to. The effect keeps the
  // write out of the render phase; the keydown listener reads it at event time,
  // so it is always current.
  useEffect(() => {
    close.current = onClose
  })

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close.current()
    }
    const previous = document.body.style.overflow
    // Only the first sheet locks the page, so a nested one cannot restore 'hidden'.
    const locks = previous !== 'hidden'
    if (locks) document.body.style.overflow = 'hidden'
    document.addEventListener('keydown', onKey)
    // Focus moves into the dialog, so a keyboard user is not left on the page the
    // scrim just covered, and back out to whatever opened it.
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    box.current?.focus()
    return () => {
      if (locks) document.body.style.overflow = previous
      document.removeEventListener('keydown', onKey)
      opener?.focus()
    }
    // shortcut: Tab can still walk out of the dialog; add a focus trap here if a
    // sheet ever grows past a couple of controls.
  }, [])

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label={title}>
      <button type="button" className="scrim absolute inset-0 w-full cursor-default" aria-label="Close" onClick={onClose} />
      <div ref={box} tabIndex={-1} className="card relative max-h-[88dvh] w-full overflow-y-auto rounded-b-none rounded-t-2xl p-4 outline-none sm:max-w-lg sm:rounded-2xl">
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
