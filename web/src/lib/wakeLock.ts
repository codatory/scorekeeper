// Screen wake lock, so a phone acting as the table's scoreboard does not dim
// mid-hand. Entirely best-effort: the API is missing on some browsers and denied
// on others, and none of that is worth telling the player about.

import { useEffect } from 'react'

interface WakeLockSentinelLike {
  release(): Promise<void>
}

type WakeLockNavigator = Navigator & {
  wakeLock?: { request(type: 'screen'): Promise<WakeLockSentinelLike> }
}

export function useWakeLock(enabled: boolean): void {
  useEffect(() => {
    if (!enabled || typeof navigator === 'undefined' || typeof document === 'undefined') return
    const wakeLock = (navigator as WakeLockNavigator).wakeLock
    if (!wakeLock) return

    let sentinel: WakeLockSentinelLike | null = null
    const request = () => {
      wakeLock
        .request('screen')
        .then((lock) => {
          sentinel = lock
        })
        .catch(() => {
          sentinel = null
        })
    }
    // The lock is dropped when the tab hides, so re-take it on the way back.
    const onVisible = () => {
      if (document.visibilityState === 'visible') request()
    }

    request()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      void sentinel?.release().catch(() => undefined)
      sentinel = null
    }
  }, [enabled])
}
