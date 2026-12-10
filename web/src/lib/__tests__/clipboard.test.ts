import { afterEach, describe, expect, it, vi } from 'vitest'
import { copyText } from '../clipboard'

describe('copyText', () => {
  const removed: unknown[] = []

  afterEach(() => vi.unstubAllGlobals())

  /**
   * A document with no async clipboard, so the legacy textarea path runs. The
   * stub is deliberately loose: clipboard.ts is typechecked against lib.dom and
   * this only has to survive at runtime.
   */
  function legacy(execCommand: () => boolean): void {
    removed.length = 0
    vi.stubGlobal('navigator', {})
    vi.stubGlobal('document', {
      createElement: () => ({
        style: {},
        setAttribute: () => undefined,
        select: () => undefined,
        setSelectionRange: () => undefined,
        value: '',
      }),
      body: {
        appendChild: () => undefined,
        removeChild: (node: unknown) => removed.push(node),
      },
      execCommand,
    })
  }

  it('takes the textarea back out when the copy command throws', async () => {
    legacy(() => {
      throw new Error('copy failed')
    })
    expect(await copyText('Ana +1')).toBe(false)
    expect(removed).toHaveLength(1)
  })

  it('takes the textarea back out on a clean copy', async () => {
    legacy(() => true)
    expect(await copyText('Ana +1')).toBe(true)
    expect(removed).toHaveLength(1)
  })
})
