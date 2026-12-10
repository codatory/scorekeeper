import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { leadingZeroBits, sha256, solveProof } from '../pow'

/**
 * The shared cross-language vector: Go's verifier (internal/server/pow_test.go)
 * and this solver are both pinned to the same first nonce and digest, so a
 * change to either side's hashing fails a suite. It lives directly under
 * testdata/, not testdata/fixtures/: that directory is the parity corpus's,
 * and its harness folds every *.json it finds.
 */
const vector = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, '../../../../testdata/pow_vectors.json'), 'utf8'),
) as { challenge: string; difficulty: number; nonce: string; digest_hex: string }

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

describe('sha256', () => {
  it('matches the canonical test vectors', () => {
    const enc = new TextEncoder()
    expect(toHex(sha256(enc.encode('')))).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    )
    expect(toHex(sha256(enc.encode('abc')))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
  })

  it('agrees with Go on the shared fixture digest', () => {
    const enc = new TextEncoder()
    expect(toHex(sha256(enc.encode(vector.challenge + vector.nonce)))).toBe(vector.digest_hex)
  })
})

describe('solveProof', () => {
  it('finds the same first nonce the Go suite pins', async () => {
    const solution = await solveProof(vector.challenge, vector.difficulty)
    expect(solution?.nonce).toBe(vector.nonce)
    const digest = sha256(new TextEncoder().encode(vector.challenge + vector.nonce))
    expect(leadingZeroBits(digest)).toBeGreaterThanOrEqual(vector.difficulty)
  })

  it('gives up on a difficulty no nonce can reach', async () => {
    // 200 bits is beyond SHA-256's output; the search must stop, not spin.
    // The cap is injectable so the give-up path is testable without burning
    // the full default budget.
    const solution = await solveProof('unreachable', 200, 2048, 5000)
    expect(solution).toBeNull()
  })
})