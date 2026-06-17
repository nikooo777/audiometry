/**
 * Deterministic log-spaced frequency generator (§3). Two sessions with the same
 * settings produce an identical set, which cross-session comparison requires.
 */

import { POINTS_PER_OCTAVE, type FrequencyPoint, type Resolution } from './types.ts'

export const F_LOW = 10

/** Priority bands sampled at 2× resolution (§3). */
const DENSE_BANDS: ReadonlyArray<[number, number]> = [
  [2000, 4000],
  [8000, 16000],
]

/**
 * Outside this band a point is flagged low-confidence: below 20 Hz and above
 * the ISO 226 ceiling (12.5 kHz), where the EQ curve is extrapolated (§4) and
 * transducers grow unreliable (§2.3).
 */
const LOW_CONF_BELOW = 20
const LOW_CONF_ABOVE = 12500

function latticeFrom(fLow: number, pointsPerOctave: number, topHz: number): number[] {
  const out: number[] = []
  for (let n = 0; ; n++) {
    const f = fLow * Math.pow(2, n / pointsPerOctave)
    if (f > topHz) break
    out.push(f)
  }
  return out
}

export interface FrequencySet {
  points: FrequencyPoint[]
  resolution: Resolution
  topHz: number
  hash: string
}

/**
 * @param topHz the effective top frequency (= min(25 kHz, ~Nyquist), §2.2)
 */
export function generateFrequencySet(resolution: Resolution, topHz: number): FrequencySet {
  const ppo = POINTS_PER_OCTAVE[resolution]

  const base = latticeFrom(F_LOW, ppo, topHz)
  const dense: number[] = []
  for (const [lo, hi] of DENSE_BANDS) {
    if (lo > topHz) continue
    // Same f_low anchor at 2× resolution, kept to the band — interleaves the
    // base lattice rather than forming a misaligned grid.
    for (const f of latticeFrom(F_LOW, ppo * 2, Math.min(hi, topHz))) {
      if (f >= lo && f <= hi) dense.push(f)
    }
  }

  const snapped = [...base, ...dense].map((f) => Math.round(f))
  const unique = [...new Set(snapped)].filter((f) => f >= F_LOW).sort((a, b) => a - b)

  const points: FrequencyPoint[] = unique.map((hz) => ({
    hz,
    lowConfidence: hz < LOW_CONF_BELOW || hz > LOW_CONF_ABOVE,
  }))

  return {
    points,
    resolution,
    topHz,
    hash: hashFrequencySet(resolution, topHz, unique),
  }
}

/**
 * Rebuild a FrequencySet from a stored exact Hz list (§3) — used on resume so the
 * tested set is honored verbatim rather than re-derived (robust to generator
 * changes). The low-confidence flag is recomputed from the same boundaries.
 */
export function reconstructFrequencySet(
  hz: number[],
  resolution: Resolution,
  topHz: number,
  hash: string,
): FrequencySet {
  return {
    points: hz.map((f) => ({ hz: f, lowConfidence: f < LOW_CONF_BELOW || f > LOW_CONF_ABOVE })),
    resolution,
    topHz,
    hash,
  }
}

function hashFrequencySet(resolution: Resolution, topHz: number, hz: number[]): string {
  let h = 2166136261 >>> 0
  const payload = `${resolution}|${topHz}|${hz.join(',')}`
  for (let i = 0; i < payload.length; i++) {
    h ^= payload.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0).toString(16)
}
