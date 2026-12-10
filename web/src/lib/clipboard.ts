// Clipboard with a fallback, because LAN mode is plain http://192.168.x.x and
// the async clipboard API only exists in secure contexts.

export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    /* fall through to the legacy path */
  }
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    try {
      area.select()
      // execCommand reports whether the command is supported, not whether the
      // bytes landed, so a false here is a real failure but a true is not a
      // receipt. It is the only signal the legacy path gives.
      return document.execCommand('copy')
    } finally {
      document.body.removeChild(area)
    }
  } catch {
    return false
  }
}
