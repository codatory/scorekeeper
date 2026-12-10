import { useEffect, useRef, useState } from 'react'
import { roomPath, tvPath } from '../lib/router'
import { copyText } from '../lib/clipboard'
import { Button, Modal, Qr } from './ui'

function absolute(path: string): string {
  if (typeof location === 'undefined') return path
  return new URL(path, location.href).href
}

/**
 * The join screen: a code to read aloud, a QR for anyone who would rather scan,
 * and separate links for a player and for the television.
 */
export function ShareModal({
  code,
  local,
  onGoLive,
  onClose,
}: {
  code: string
  local?: boolean
  onGoLive?: () => void
  onClose: () => void
}) {
  const [copied, setCopied] = useState<string | null>(null)
  const [copyFailed, setCopyFailed] = useState<string | null>(null)
  const fade = useRef<ReturnType<typeof setTimeout> | null>(null)
  const playerUrl = absolute(roomPath(code))
  const tvUrl = absolute(tvPath(code))

  // A copied/failed flash timer outlives the click that armed it; the cleanup
  // cancels it with the sheet rather than letting it fire into an unmounted
  // tree (and keeps the state honest if the sheet reopens).
  useEffect(
    () => () => {
      if (fade.current) clearTimeout(fade.current)
    },
    [],
  )

  const copy = async (label: string, value: string) => {
    if (fade.current) clearTimeout(fade.current)
    if (await copyText(value)) {
      setCopied(label)
      fade.current = setTimeout(() => setCopied(null), 2000)
    } else {
      // A refused programmatic copy (iOS Safari outside a user gesture) must
      // not look like success: say so, and let the player select the URL by
      // hand instead of hunting for a confirmation that never comes.
      setCopyFailed(label)
      fade.current = setTimeout(() => setCopyFailed(null), 3000)
    }
  }

  return (
    <Modal title={local ? 'This table is offline' : 'Invite the table'} onClose={onClose}>
      <div className="flex flex-col gap-4">
        <div className="card flex items-center justify-between gap-3 p-4">
          <div>
            <div className="text-xs uppercase tracking-wide text-muted">Room code</div>
            <div className="num display text-5xl font-semibold tracking-[0.18em]">{code}</div>
          </div>
          <Qr value={playerUrl} className="h-24 w-24 shrink-0" />
        </div>

        {local ? (
          <div className="card p-4 text-sm text-muted">
            Everything tapped here is saved on this phone. Going live opens a room and uploads the game as it
            stands, so the rest of the table can join mid-session.
            {onGoLive ? (
              <Button variant="primary" className="mt-3 w-full" onClick={onGoLive}>
                Share / Go live
              </Button>
            ) : null}
          </div>
        ) : null}

        <div className="flex flex-col gap-2">
          <LinkRow
            label="Player joins"
            url={playerUrl}
            copied={copied === 'player'}
            failed={copyFailed === 'player'}
            onCopy={() => copy('player', playerUrl)}
          />
          <LinkRow
            label="Television"
            url={tvUrl}
            copied={copied === 'tv'}
            failed={copyFailed === 'tv'}
            onCopy={() => copy('tv', tvUrl)}
          />
        </div>
        <p className="text-xs text-muted">
          Anyone who opens these links needs the code above. Codes are four characters and skip the letters that
          get read aloud wrong.
        </p>
      </div>
    </Modal>
  )
}

function LinkRow({
  label,
  url,
  copied,
  failed,
  onCopy,
}: {
  label: string
  url: string
  copied: boolean
  failed: boolean
  onCopy: () => void
}) {
  return (
    <div className="inset flex items-center gap-2 p-2">
      <div className="min-w-0 flex-1">
        <div className="text-xs uppercase tracking-wide text-muted">{label}</div>
        <div className="truncate text-sm">{url}</div>
      </div>
      <Button size="sm" onClick={onCopy}>
        {copied ? 'Copied' : failed ? 'Copy failed' : 'Copy'}
      </Button>
    </div>
  )
}
