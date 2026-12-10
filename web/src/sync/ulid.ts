// Monotonic ULID generation for client-side event ids.
//
// event_id is both the deduplication key and the last-write-wins tie-breaker, so
// ids produced by one device must be strictly increasing even when several taps
// land inside the same millisecond -- which is exactly what a rapid +1 burst on a
// phone looks like.

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ' // Crockford Base32, as in domain/types.ts

/** Timestamp of the id handed out last, kept so a stepped-back clock cannot rewind ids. */
let lastMs = -1
/** Low 80 bits of the last id, incremented when the clock has not moved. */
let suffix: Uint8Array = new Uint8Array(10)

/** Highest timestamp a ULID carries: 48 bits of milliseconds. */
const MAX_MS = 2 ** 48 - 1

/**
 * 26-character ULID: 48-bit millisecond timestamp plus 80 bits of randomness,
 * Crockford-base32 encoded so plain string comparison matches creation order.
 */
export function ulid(now: number = Date.now()): string {
  // A non-finite `now` would poison the generator for good: `NaN > lastMs` is
  // false forever, so every later id would carry a zero timestamp and lose every
  // last-write-wins tie-break it is compared in. The upper clamp matters for the
  // same reason in mirror image: a bogus huge clock (or the year 10896) would
  // wrap through the 48-bit field and emit ids that sort *before* earlier ones.
  const ms = Number.isFinite(now)
    ? Math.min(MAX_MS, Math.max(0, Math.floor(now)))
    : Math.min(MAX_MS, Math.max(0, lastMs, Date.now()))
  if (ms > lastMs) {
    lastMs = ms
    suffix = randomSuffix()
  } else {
    // Same millisecond, or the clock stepped backwards: bump the low bits so the
    // next id still sorts after the previous one.
    bumpSuffix()
  }
  return encode(lastMs, suffix)
}

/** Originating-device identifier, e.g. `cli_01J…`. Stable for the page session. */
export function newClientId(): string {
  return `cli_${ulid()}`
}

/** Test hook: makes the generator behave as if no id had been issued yet. */
export function resetUlid(): void {
  lastMs = -1
  suffix = new Uint8Array(10)
}

function randomSuffix(): Uint8Array {
  // The bare `crypto` global does not exist everywhere this module could be
  // imported (an SSR pass, an old embedded WebView). Event ids are dedup keys
  // and tie-breakers, so a missing generator fails loudly here rather than
  // degrading to a weaker source of randomness.
  const webCrypto = globalThis.crypto
  if (!webCrypto?.getRandomValues) {
    throw new Error('ulid: no Web Crypto getRandomValues; cannot generate event ids here')
  }
  const bytes = new Uint8Array(10)
  webCrypto.getRandomValues(bytes)
  return bytes
}

function bumpSuffix(): void {
  for (let i = suffix.length - 1; i >= 0; i--) {
    suffix[i] = (suffix[i] + 1) & 0xff
    if (suffix[i] !== 0) return
  }
  // 80 bits of overflow in one millisecond is not reachable in practice; refilling
  // keeps the function total rather than throwing on an impossible input.
  suffix = randomSuffix()
}

function encode(ms: number, low: Uint8Array): string {
  const bytes = new Uint8Array(16)
  let rest = ms
  for (let i = 5; i >= 0; i--) {
    bytes[i] = rest & 0xff
    rest = Math.floor(rest / 256)
  }
  bytes.set(low, 6)

  // 128 bits into 26 characters of 5 bits each; the top character carries only
  // the 3 significant bits, which is why a ULID starts at most at '7'.
  let out = ''
  let value = 0
  let bits = 0
  for (const b of bytes) {
    value = (value << 8) | b
    bits += 8
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31]
  return out
}
