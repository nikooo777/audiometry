/**
 * ISO 226:2023 normal equal-loudness-level contours.
 *
 * We implement Formula (1) with the Table 1 coefficients (29 frequencies,
 * 20 Hz–12.5 kHz) to derive the sound-pressure level Lf of a pure tone at a
 * given loudness level Ln (phon). See plan §4 and §11.
 *
 * Data source: ISO-226-2023.pdf (local, not committed — personal use).
 *
 * IMPORTANT: the browser has no absolute SPL, so we only ever use the *shape*
 * of the contour at a nominal phon level — never absolute levels. The curve is
 * applied as attenuation only (§4): sensitive bands are cut, bands the contour
 * would boost are clamped to 0 dB.
 */

import { clamp } from './level.ts'

interface Iso226Row {
  /** Frequency in Hz. */
  f: number
  /** Exponent for loudness perception. */
  af: number
  /** Magnitude of the linear transfer function, normalized at 1 kHz, in dB. */
  Lu: number
  /** Threshold of hearing in dB. */
  Tf: number
}

/** ISO 226:2023, Table 1. */
const TABLE_1: readonly Iso226Row[] = [
  { f: 20, af: 0.635, Lu: -31.5, Tf: 78.1 },
  { f: 25, af: 0.602, Lu: -27.2, Tf: 68.7 },
  { f: 31.5, af: 0.569, Lu: -23.1, Tf: 59.5 },
  { f: 40, af: 0.537, Lu: -19.3, Tf: 51.1 },
  { f: 50, af: 0.509, Lu: -16.1, Tf: 44.0 },
  { f: 63, af: 0.482, Lu: -13.1, Tf: 37.5 },
  { f: 80, af: 0.456, Lu: -10.4, Tf: 31.5 },
  { f: 100, af: 0.433, Lu: -8.2, Tf: 26.5 },
  { f: 125, af: 0.412, Lu: -6.3, Tf: 22.1 },
  { f: 160, af: 0.391, Lu: -4.6, Tf: 17.9 },
  { f: 200, af: 0.373, Lu: -3.2, Tf: 14.4 },
  { f: 250, af: 0.357, Lu: -2.1, Tf: 11.4 },
  { f: 315, af: 0.343, Lu: -1.2, Tf: 8.6 },
  { f: 400, af: 0.33, Lu: -0.5, Tf: 6.2 },
  { f: 500, af: 0.32, Lu: 0.0, Tf: 4.4 },
  { f: 630, af: 0.311, Lu: 0.4, Tf: 3.0 },
  { f: 800, af: 0.303, Lu: 0.5, Tf: 2.2 },
  { f: 1000, af: 0.3, Lu: 0.0, Tf: 2.4 },
  { f: 1250, af: 0.295, Lu: -2.7, Tf: 3.5 },
  { f: 1600, af: 0.292, Lu: -4.2, Tf: 1.7 },
  { f: 2000, af: 0.29, Lu: -1.2, Tf: -1.3 },
  { f: 2500, af: 0.29, Lu: 1.4, Tf: -4.2 },
  { f: 3150, af: 0.289, Lu: 2.3, Tf: -6.0 },
  { f: 4000, af: 0.289, Lu: 1.0, Tf: -5.4 },
  { f: 5000, af: 0.289, Lu: -2.3, Tf: -1.5 },
  { f: 6300, af: 0.293, Lu: -7.2, Tf: 6.0 },
  { f: 8000, af: 0.303, Lu: -11.2, Tf: 12.6 },
  { f: 10000, af: 0.323, Lu: -10.9, Tf: 13.9 },
  { f: 12500, af: 0.354, Lu: -3.5, Tf: 12.3 },
]

export const ISO226_MIN_HZ = TABLE_1[0].f
export const ISO226_MAX_HZ = TABLE_1[TABLE_1.length - 1].f

/** Default nominal loudness anchor for the EQ-curve shape (§4, tunable §12). */
export const DEFAULT_PHON = 40

/**
 * Interpolate the Table 1 coefficients at an arbitrary frequency, linear in
 * log-frequency. Outside [20, 12500] Hz we hold the edge row (conservative
 * extrapolation, §4) — callers should flag those points as low-confidence.
 */
function coeffsAt(hz: number): Iso226Row {
  if (hz <= ISO226_MIN_HZ) return TABLE_1[0]
  if (hz >= ISO226_MAX_HZ) return TABLE_1[TABLE_1.length - 1]

  let hi = 1
  while (TABLE_1[hi].f < hz) hi++
  const lo = hi - 1
  const a = TABLE_1[lo]
  const b = TABLE_1[hi]
  const t = (Math.log2(hz) - Math.log2(a.f)) / (Math.log2(b.f) - Math.log2(a.f))
  return {
    f: hz,
    af: a.af + t * (b.af - a.af),
    Lu: a.Lu + t * (b.Lu - a.Lu),
    Tf: a.Tf + t * (b.Tf - a.Tf),
  }
}

/**
 * ISO 226:2023 Formula (1): sound-pressure level Lf (dB) of a pure tone at
 * frequency `hz` that has loudness level `phon`. Valid 20–90 phon.
 */
export function splForLoudness(hz: number, phon: number): number {
  const { af, Lu, Tf } = coeffsAt(hz)
  const Af =
    Math.pow(4e-10, 0.3 - af) * (Math.pow(10, 0.03 * phon) - Math.pow(10, 0.072)) +
    Math.pow(10, (af * (Tf + Lu)) / 10)
  return (10 / af) * Math.log10(Af) - Lu
}

/**
 * Attenuation-only EQ weighting for one frequency (§4):
 * `eqAtten(f) = min(0, ELCshape(f))`, where ELCshape is the contour's dB offset
 * from 1 kHz at the nominal phon level. Sensitive bands (which need less level
 * for equal loudness) are cut; bands the contour would boost are clamped to 0.
 * Result is always ≤ 0 dB, so no band's ceiling can exceed the reference.
 */
export function eqAttenuationDb(hz: number, phon: number = DEFAULT_PHON): number {
  const ref = splForLoudness(1000, phon)
  const here = splForLoudness(hz, phon)
  return Math.min(0, here - ref)
}

/** Whether `hz` is covered by ISO 226 data (vs. our own extrapolation). */
export function isWithinIso226(hz: number): boolean {
  return hz >= ISO226_MIN_HZ && hz <= ISO226_MAX_HZ
}

/** Build a lookup of attenuation values for a list of frequencies. */
export function buildEqCurve(
  frequenciesHz: number[],
  phon: number = DEFAULT_PHON,
): Map<number, number> {
  const curve = new Map<number, number>()
  for (const hz of frequenciesHz) {
    curve.set(hz, clamp(eqAttenuationDb(hz, phon), -80, 0))
  }
  return curve
}
