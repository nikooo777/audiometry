/**
 * Threshold statistics and the censored-aware cell aggregation (§5).
 *
 * Censored runs are never treated as exact values: range / "settled" / outlier
 * rejection operate on non-censored runs only, and a cell with ≥ half its runs
 * censored is reported as a bound, not a number.
 */

import type { CellResult, Censored, Ear, RunRecord } from './types.ts'

/** Range (max−min) that triggers extra runs; below it the cell has "settled". */
export const SPREAD_THRESHOLD_DB = 6
/** A run deviating from the median by ≥ this is dropped as an outlier. */
export const OUTLIER_DB = 10
export const MIN_RUNS = 3
export const MAX_RUNS = 6

export function median(values: number[]): number {
  if (values.length === 0) return NaN
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]
}

export function stddev(values: number[]): number {
  if (values.length < 2) return 0
  const mean = values.reduce((a, b) => a + b, 0) / values.length
  const variance =
    values.reduce((a, b) => a + (b - mean) ** 2, 0) / (values.length - 1)
  return Math.sqrt(variance)
}

export function range(values: number[]): number {
  if (values.length === 0) return Infinity
  return Math.max(...values) - Math.min(...values)
}

/** Non-catch runs only — catch trials never contribute to the threshold. */
function realRuns(runs: RunRecord[]): RunRecord[] {
  return runs.filter((r) => !r.isCatch)
}

/**
 * Mark non-censored runs ≥ OUTLIER_DB from the median as discarded, dropping the
 * most-deviating first and only while at least MIN_RUNS accepted runs remain (§5).
 */
export function applyOutlierRule(runs: RunRecord[]): RunRecord[] {
  const eligible = runs
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => !r.isCatch && r.censored === 'none')
  if (eligible.length <= MIN_RUNS) {
    // Not enough runs to drop any without falling below the minimum.
    return runs.map((r) => (r.isCatch || r.censored !== 'none' ? r : { ...r, discardedOutlier: false }))
  }
  const med = median(eligible.map(({ r }) => r.correctedLevelDb))
  const maxDrop = eligible.length - MIN_RUNS
  const drop = new Set(
    eligible
      .map(({ r, i }) => ({ i, dev: Math.abs(r.correctedLevelDb - med) }))
      .filter((c) => c.dev >= OUTLIER_DB)
      .sort((a, b) => b.dev - a.dev)
      .slice(0, maxDrop)
      .map((c) => c.i),
  )
  return runs.map((r, i) =>
    r.isCatch || r.censored !== 'none' ? r : { ...r, discardedOutlier: drop.has(i) },
  )
}

/** Has this cell's non-censored spread settled below the threshold? */
export function hasSettled(runs: RunRecord[]): boolean {
  const accepted = realRuns(applyOutlierRule(runs)).filter(
    (r) => r.censored === 'none' && !r.discardedOutlier,
  )
  if (accepted.length < 2) return false
  return range(accepted.map((r) => r.correctedLevelDb)) < SPREAD_THRESHOLD_DB
}

export function aggregateCell(
  freq: number,
  ear: Ear,
  rawRuns: RunRecord[],
  ceilingDb: number,
  floorDb: number,
  lowConfidence: boolean,
): CellResult {
  const runRecords = applyOutlierRule(rawRuns)
  const real = realRuns(runRecords)
  const rightCensored = real.filter((r) => r.censored === 'right').length
  const leftCensored = real.filter((r) => r.censored === 'left').length
  const accepted = real.filter((r) => r.censored === 'none' && !r.discardedOutlier)

  const catchTrials = runRecords.filter((r) => r.isCatch).length
  const falseAlarms = runRecords.filter((r) => r.isCatch && r.falseAlarm).length

  let censored: Censored = 'none'
  let thresholdDb: number | null = null
  let sd: number | null = null
  let boundDb: number | null = null

  if (accepted.length >= MIN_RUNS) {
    // Enough good detections — report the threshold. Right-censored runs from a
    // ceiling-escalation probe are "not heard at that lower level", not evidence
    // the cell is inaudible, so they don't override a measured threshold.
    thresholdDb = median(accepted.map((r) => r.correctedLevelDb))
    sd = stddev(accepted.map((r) => r.correctedLevelDb))
  } else if (rightCensored > accepted.length && rightCensored >= leftCensored) {
    censored = 'right'
    boundDb = ceilingDb
  } else if (leftCensored > accepted.length) {
    censored = 'left'
    // Bound at the lowest level actually tested with an immediate detection
    // (threshold ≤ that), not the theoretical floor we never reached.
    const starts = real
      .filter((r) => r.censored === 'left' && Number.isFinite(r.startLevelDb))
      .map((r) => r.startLevelDb)
    boundDb = starts.length ? Math.min(...starts) : floorDb
  } else if (accepted.length > 0) {
    // 1–2 good runs and not majority-censored — report, flagged low confidence.
    thresholdDb = median(accepted.map((r) => r.correctedLevelDb))
    sd = stddev(accepted.map((r) => r.correctedLevelDb))
  } else {
    censored = 'right'
    boundDb = ceilingDb
  }

  return {
    freq,
    ear,
    censored,
    thresholdDb,
    sd,
    boundDb,
    runRecords,
    catchTrials,
    falseAlarms,
    lowConfidence: lowConfidence || censored !== 'none' || rightCensored + leftCensored > 0,
  }
}
