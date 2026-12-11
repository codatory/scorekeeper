// Own-property guards for synced maps.
//
// A leaf module on purpose: both the canonical domain selectors and the game
// elements need these, and neither may depend on the other. Synced payloads are
// plain objects, so an id or track name shaped like `constructor` or `toString`
// would otherwise resolve through the prototype.

export function own<T>(map: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(map, key) ? map[key] : undefined
}

/** A synced cell only counts when it really holds a finite number. */
export function ownNumber(map: Record<string, number>, key: string): number | null {
  const value = own(map, key)
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}
