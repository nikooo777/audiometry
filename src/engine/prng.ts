/**
 * Seedable PRNG (mulberry32) so a session's shuffle is reproducible from its
 * stored seed for audit (§5). Note: resume relies on the persisted queue, not
 * on replaying the seed (§8).
 */

export function hashStringToSeed(str: string): number {
  let h = 2166136261 >>> 0
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

export class Prng {
  private state: number

  constructor(seed: number | string) {
    this.state = typeof seed === 'string' ? hashStringToSeed(seed) : seed >>> 0
  }

  /** Current internal state — pass to `new Prng(state)` to resume the stream. */
  getState(): number {
    return this.state
  }

  /** Next float in [0, 1). */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0
    let t = this.state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }

  /** In-place Fisher–Yates shuffle. */
  shuffle<T>(arr: T[]): T[] {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(this.next() * (i + 1))
      ;[arr[i], arr[j]] = [arr[j], arr[i]]
    }
    return arr
  }
}
