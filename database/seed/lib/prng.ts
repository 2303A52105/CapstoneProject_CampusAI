/**
 * Deterministic seeded PRNG (mulberry32). We deliberately avoid Math.random()
 * so the generated dataset is reproducible run-to-run — re-seeding twice
 * produces the identical dataset rather than a new random one each time.
 */
export function mulberry32(seed: number): () => number {
  let a = seed;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Hash a string into a 32-bit int, used to derive a stable per-sensor seed. */
export function hashStringToSeed(str: string): number {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = (hash << 5) - hash + str.charCodeAt(i);
    hash |= 0;
  }
  return hash;
}

/** Returns a small bounded noise value in [-amplitude, +amplitude]. */
export function boundedNoise(rand: () => number, amplitude: number): number {
  return (rand() * 2 - 1) * amplitude;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
