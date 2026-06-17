/**
 * Calibration model and the per-frequency ceiling/floor in dBFS (§4, §5).
 *
 * The comfort reference (a "clearly audible but comfortable" 1 kHz level) is the
 * zero of the relative scale. The ceiling is the loudest the scan will output;
 * the attenuation-only EQ curve lowers it for sensitive bands so no band is
 * louder than the reference. The floor is the (intended-inaudible) start level.
 */

import { DEFAULT_PHON, eqAttenuationDb } from '../audio/iso226.ts'
import { MIN_DBFS } from '../audio/level.ts'

/** Span from ceiling down to the absolute floor (§5, tunable §12). */
export const DYN_RANGE_DB = 80

export interface Calibration {
  /** Comfort 1 kHz level in dBFS — the zero of the relative scale. */
  referenceGainDbFS: number
  /** Loudest scan output at 1 kHz in dBFS (≤ 0); EQ lowers it per band. */
  referenceCeilingDbFS: number
  /** Nominal phon level for the ISO 226 curve shape. */
  assumedPhon: number
  /** Measured reaction time in ms, for the ascending-ramp correction. */
  rtEstimateMs: number
}

export function defaultCalibration(): Calibration {
  return {
    referenceGainDbFS: -25,
    referenceCeilingDbFS: -25,
    assumedPhon: DEFAULT_PHON,
    rtEstimateMs: 250,
  }
}

export function ceilingForFreq(cal: Calibration, hz: number): number {
  return cal.referenceCeilingDbFS + eqAttenuationDb(hz, cal.assumedPhon)
}

export function floorForFreq(cal: Calibration, hz: number): number {
  return Math.max(MIN_DBFS, ceilingForFreq(cal, hz) - DYN_RANGE_DB)
}

/** Convert an absolute dBFS measurement to the relative scale (0 = comfort). */
export function relativeThresholdDb(measuredDbFS: number, cal: Calibration): number {
  return measuredDbFS - cal.referenceGainDbFS
}
