import { useEffect, useState } from 'react'
import { HEALTH_ENDPOINT } from '../lib/api'

/**
 * Which build is on screen, and whether that screen is lying.
 *
 * The serving binary substitutes its stamp into the shell's meta tag, so the
 * version is there from the first paint: nothing to wait on, and an offline
 * table still names the build whose shell it cached. The catch is that a
 * service worker can hand back a shell precached before the last deploy, which
 * is exactly the moment the number on screen is wrong. /api/health reports the
 * binary running *now*, so the two disagreeing means the shell is stale.
 *
 * The mismatch is offered as a reload rather than performed: a phone at the
 * table gets asked, not yanked mid-round.
 */

// The hole web/index.html leaves for the server to fill.
const PLACEHOLDER = '__SCOREKEEPER_VERSION__'

/**
 * What an unsubstituted shell reads as. The vite dev server never substitutes,
 * so `dev` there means nobody stamped this -- not that this is the dev build --
 * which is also why it never earns the stale warning: reloading a dev server
 * changes nothing.
 */
const UNSTAMPED = 'dev'

function shellStamp(): string {
  // The render tests push this component through renderToStaticMarkup, and
  // there is no document there to read.
  if (typeof document === 'undefined') return UNSTAMPED
  const content = document.querySelector<HTMLMetaElement>('meta[name="scorekeeper:version"]')?.content
  return !content || content === PLACEHOLDER ? UNSTAMPED : content
}

export function VersionStamp() {
  const shell = shellStamp()
  const [server, setServer] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    fetch(HEALTH_ENDPOINT)
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { version?: string } | null) => {
        const stamp = body?.version
        if (!cancelled && typeof stamp === 'string' && stamp) setServer(stamp)
      })
      .catch(() => {
        // Unreachable server, or an older one without the field: the shell's own
        // stamp stands, with nothing to compare it against.
      })
    return () => {
      cancelled = true
    }
  }, [])

  // An unstamped shell is compared against nothing: every server would disagree
  // with it, and the disagreement would be permanent.
  const stale = server !== null && server !== shell && shell !== UNSTAMPED

  return (
    <p className="num text-center text-[0.7rem] tracking-wide text-muted">
      {shell}
      {stale ? (
        <>
          {' \u00b7 '}
          <button type="button" className="underline decoration-dotted underline-offset-2" onClick={() => void reload()}>
            reload for {server}
          </button>
        </>
      ) : null}
    </p>
  )
}

/**
 * Reload into the shell the server has now. The worker is asked to check before
 * the reload so it lands on the new build rather than the cached one that
 * caused this; if that build has not arrived yet, the footer shows the same
 * mismatch again and the tap can be repeated -- which beats reloading blindly
 * into the page that was already on screen.
 */
async function reload(): Promise<void> {
  try {
    const registration = await navigator.serviceWorker?.getRegistration()
    await registration?.update()
  } catch {
    // No worker, or the check failed. Reload anyway.
  }
  window.location.reload()
}