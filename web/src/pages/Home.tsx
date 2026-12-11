import { useEffect, useRef, useState } from 'react'
import { generateRoomCode, validRoomCode } from '../domain/types'
import { lastRoom, localRoom, setLocalRoom } from '../lib/device'
import { navigate, roomPath } from '../lib/router'
import { CREATE_ROOM_ENDPOINT } from '../lib/api'
import { TEMPLATES } from '../templates'
import { Button, Card, Field, TextInput } from '../components/ui'
import { ThemeToggle } from '../components/ThemeToggle'
import { VersionStamp } from '../components/VersionStamp'

// The catalog is static, so the footer counts are computed once, not per render.
const TEMPLATE_COUNT = TEMPLATES.length
const ENGINE_COUNT = new Set(TEMPLATES.map((template) => template.engine)).size

/**
 * The front door: make a table, join one by code, or start one that never leaves
 * the phone. All three land on the same room page.
 */
export function Home() {
  const [name, setName] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // The router swaps this component in and out per route, so a mount-time read
  // is always fresh -- and typing a name or a code does not re-read localStorage
  // on every keystroke.
  const [recent] = useState(() => lastRoom())
  const [offline] = useState(() => localRoom())
  // create() outlives its own button: a successful fetch navigates away, and
  // the finally block would then set state on an unmounted component.
  const alive = useRef(true)
  useEffect(() => () => {
    alive.current = false
  }, [])

  const create = async () => {
    setBusy(true)
    setError(null)
    try {
      const response = await fetch(CREATE_ROOM_ENDPOINT, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: name.trim() }),
      })
      if (!response.ok) {
        throw new Error(`The server said no (HTTP ${response.status}). Try again, or play offline and go live later.`)
      }
      const body = (await response.json()) as { room_code?: string }
      if (!body.room_code) throw new Error('The server did not name the room.')
      navigate(roomPath(body.room_code))
    } catch (err) {
      // fetch rejects with a TypeError when the request never reached the
      // server; anything thrown above is the server answering -- a 429 or a
      // 500 dressed up as "not answering" would send the player to check a
      // network that is working fine.
      if (!alive.current) return
      if (err instanceof TypeError) {
        setError('That server is not answering. Check the address, or play offline and go live later.')
      } else {
        setError(err instanceof Error ? err.message : 'Could not open a room.')
      }
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  const join = () => {
    const trimmed = code.trim().toUpperCase()
    if (!validRoomCode(trimmed)) {
      setError('A room code is four characters, and never has an I, L, O or U.')
      return
    }
    navigate(roomPath(trimmed))
  }

  const playOffline = () => {
    const code2 = offline ?? generateRoomCode()
    setLocalRoom(code2)
    navigate(roomPath(code2))
  }

  return (
    <main className="mx-auto flex w-full max-w-lg flex-col gap-4 p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
      <header className="flex items-start justify-between gap-3 pt-2">
        <div>
          <h1 className="display text-4xl">Scorekeeper</h1>
          <p className="mt-1 text-sm text-muted">
            One table, every phone, no accounts. Built to keep scoring when the Wi-Fi does not.
          </p>
        </div>
        <ThemeToggle />
      </header>

      {recent && recent !== offline ? (
        <Card className="flex items-center justify-between gap-3 p-3">
          <span className="text-sm text-muted">
            Last table <strong className="num text-ink">{recent}</strong>
          </span>
          <Button size="sm" onClick={() => navigate(roomPath(recent))}>
            Rejoin
          </Button>
        </Card>
      ) : null}

      <Card className="flex flex-col gap-3 p-4">
        <h2 className="display text-xl">Start a game night</h2>
        <Field label="Table name" hint="Optional. It shows on the television and the recap card.">
          <TextInput
            value={name}
            maxLength={60}
            placeholder="Thursday night"
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Button variant="primary" disabled={busy} onClick={create}>
          {busy ? 'Opening\u2026' : 'Create a room'}
        </Button>
      </Card>

      <Card className="flex flex-col gap-3 p-4">
        <h2 className="display text-xl">Join a table</h2>
        <form
          className="flex items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            join()
          }}
        >
          <Field label="Room code">
            <input
              className="field num text-center text-3xl font-semibold tracking-[0.35em] uppercase"
              value={code}
              maxLength={4}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              placeholder="K7M9"
              aria-label="Room code"
              onChange={(event) => {
                setError(null)
                setCode(event.target.value.toUpperCase())
              }}
            />
          </Field>
          <Button variant="primary" type="submit" disabled={code.trim().length !== 4}>
            Join
          </Button>
        </form>
      </Card>

      <Card className="flex flex-col gap-2 p-4">
        <h2 className="display text-xl">No network needed</h2>
        <p className="text-sm text-muted">
          {offline
            ? `Your offline table ${offline} is still saved on this phone.`
            : 'Score a whole night on this phone alone, then upload it when you find a connection.'}
        </p>
        <Button onClick={playOffline}>{offline ? 'Resume offline table' : 'Play offline'}</Button>
      </Card>

      {error ? (
        <p role="status" className="text-sm text-crimson">
          {error}
        </p>
      ) : null}

      <footer className="flex flex-col gap-1 pb-2 text-center">
        <p className="text-xs text-muted">
          {TEMPLATE_COUNT} built-in games &middot; {ENGINE_COUNT} scoring engines &middot; works offline once loaded
        </p>
        <VersionStamp />
      </footer>
    </main>
  )
}
