// Curated tabletop player tokens. Rich, print-friendly colours that hold
// contrast on both Scorepad Light and Card Table Felt -- never neon.
//
// This is roster presentation, not game data: it lives here so the shared UI
// primitives do not have to import the game catalog to colour a token.

export const PLAYER_COLORS = [
  'burgundy',
  'navy',
  'forest',
  'ochre',
  'terracotta',
  'slate',
  'plum',
  'teal',
] as const

export function colorForIndex(index: number): string {
  // JS % keeps the sign of the dividend, so a negative or fractional index would
  // read out of range and hand back undefined.
  const len = PLAYER_COLORS.length
  const normalized = Number.isFinite(index) ? ((Math.trunc(index) % len) + len) % len : 0
  return PLAYER_COLORS[normalized]
}
