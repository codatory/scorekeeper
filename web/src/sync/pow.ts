/**
 * Hashcash-style proof of work for join challenges.
 *
 * The server (internal/server/pow.go) asks for a decimal nonce whose SHA-256
 * over challenge||nonce has at least `difficulty` leading zero bits.
 * Verification is constant work; the search is the cost -- that asymmetry is
 * the whole point. The search is deterministic (lowest nonce first) so both
 * suites pin the same shared vector (testdata/fixtures/pow_vectors.json), and
 * a change to either side's hashing fails a suite.
 */

const K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
] as const

function rotr(x: number, n: number): number {
  return ((x >>> n) | (x << (32 - n))) >>> 0
}

/** SHA-256 over bytes, cross-checked against Go's crypto/sha256 by the shared vector. */
export function sha256(data: Uint8Array): Uint8Array {
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ])
  const bitLen = data.length * 8
  // Padding: the message, 0x80, zeros, then the 64-bit big-endian length.
  const padded = new Uint8Array(((((data.length + 8) >> 6) + 1) << 6))
  padded.set(data)
  padded[data.length] = 0x80
  const view = new DataView(padded.buffer)
  view.setUint32(padded.length - 8, Math.floor(bitLen / 2 ** 32))
  view.setUint32(padded.length - 4, bitLen >>> 0)

  const w = new Uint32Array(64)
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4)
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0
    }
    let a = H[0], b = H[1], c = H[2], d = H[3]
    let e = H[4], f = H[5], g = H[6], h = H[7]
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (S0 + maj) >>> 0
      h = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }
    H[0] = (H[0] + a) >>> 0
    H[1] = (H[1] + b) >>> 0
    H[2] = (H[2] + c) >>> 0
    H[3] = (H[3] + d) >>> 0
    H[4] = (H[4] + e) >>> 0
    H[5] = (H[5] + f) >>> 0
    H[6] = (H[6] + g) >>> 0
    H[7] = (H[7] + h) >>> 0
  }
  const out = new Uint8Array(32)
  const outView = new DataView(out.buffer)
  for (let i = 0; i < 8; i++) outView.setUint32(i * 4, H[i])
  return out
}

/** The number of leading zero bits in a digest. */
export function leadingZeroBits(digest: Uint8Array): number {
  let zeros = 0
  for (const byte of digest) {
    for (let shift = 7; shift >= 0; shift--) {
      if ((byte & (1 << shift)) !== 0) return zeros
      zeros++
    }
  }
  return zeros
}

export interface ProofSolution {
  nonce: string
  iterations: number
}

/**
 * Finds the lowest decimal nonce whose SHA-256 over challenge||nonce reaches
 * `difficulty` leading zero bits -- the same deterministic search the Go test
 * suite pins. Yields to the event loop periodically so a solve never freezes
 * input or repaints; a challenge no nonce can solve (a broken difficulty)
 * gives up rather than spinning forever.
 */
export async function solveProof(
  challenge: string,
  difficulty: number,
  yieldEvery = 2048,
  maxIterations = 1 << 24,
): Promise<ProofSolution | null> {
  const encoder = new TextEncoder()
  const prefix = encoder.encode(challenge)
  let iterations = 0
  for (let n = 0; n < maxIterations; n++) {
    const nonce = String(n)
    const digest = sha256(concat(prefix, encoder.encode(nonce)))
    if (leadingZeroBits(digest) >= difficulty) {
      return { nonce, iterations: iterations + 1 }
    }
    iterations++
    if (iterations % yieldEvery === 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
    }
  }
  return null
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length)
  out.set(a)
  out.set(b, a.length)
  return out
}