/**
 * @description Default for `raceWindowMs`. Next.js stamps an ISR page entry (and an `unstable_cache` entry)
 * with the time it is STORED, not the time its render started. A render that read the old
 * content and is stored after `revalidateTag` ran therefore counts as fresh and is served
 * until the next invalidation. Repeating the invalidation once this long after the first one
 * expires such entries. It must exceed your slowest page render.
 */
export const DEFAULT_RACE_WINDOW_MS = 2000
