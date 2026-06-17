/**
 * Level utilities. Internally everything is in dBFS (0 dBFS = full scale,
 * linear gain 1.0; more negative = quieter). See plan §2.7.
 */

/** Linear amplitude below which we treat the signal as effectively silent. */
export const MIN_DBFS = -100

export function dbfsToGain(dbfs: number): number {
  if (dbfs <= MIN_DBFS) return 0
  return Math.pow(10, dbfs / 20)
}

export function gainToDbfs(gain: number): number {
  if (gain <= 0) return MIN_DBFS
  return 20 * Math.log10(gain)
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}
