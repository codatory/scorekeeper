// The connection pill. It has to be readable at a glance and never alarming: on
// a ship's Wi-Fi "offline" is a normal state, not an error, because the taps are
// already saved to IndexedDB.

import type { SyncStatus } from '../sync/sync'
import { cx } from '../lib/cx'
import { Pill } from './ui'

export type Tone = 'ok' | 'warn' | 'idle'

export interface StatusView {
  text: string
  tone: Tone
}

export function statusView(status: SyncStatus, pending: number, local: boolean): StatusView {
  if (local) return { text: 'Local only', tone: 'idle' }
  if (status === 'online') {
    return pending > 0 ? { text: `Syncing ${pending}`, tone: 'warn' } : { text: 'Synced', tone: 'ok' }
  }
  if (status === 'connecting') return { text: 'Reconnecting\u2026', tone: 'warn' }
  // Nothing has been attempted yet, which is not the same as a connection lost.
  if (status === 'idle') return { text: 'Waiting\u2026', tone: 'idle' }
  return pending > 0
    ? { text: `Offline \u00b7 ${pending} queued`, tone: 'warn' }
    : { text: 'Offline', tone: 'idle' }
}

/** The dot colour behind each tone, shared with the television header. */
export const DOT: Record<Tone, string> = {
  ok: 'bg-green',
  warn: 'bg-brass',
  idle: 'bg-muted',
}

export function StatusPill({ status, pending, local }: { status: SyncStatus; pending: number; local: boolean }) {
  const view = statusView(status, pending, local)
  return (
    <Pill>
      <span className={cx('h-2 w-2 rounded-full', DOT[view.tone])} aria-hidden="true" />
      {view.text}
    </Pill>
  )
}
