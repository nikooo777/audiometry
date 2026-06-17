export type Ear = 'both' | 'left' | 'right'

export type Resolution = 'coarse' | 'normal' | 'fine'

export const POINTS_PER_OCTAVE: Record<Resolution, number> = {
  coarse: 3,
  normal: 6,
  fine: 12,
}

/** A single frequency to be tested, with hardware-confidence flagging (§3). */
export interface FrequencyPoint {
  hz: number
  /** True below 20 Hz or above the ISO 226 ceiling (12.5 kHz), where the EQ curve
   *  is extrapolated (§4) and transducers grow unreliable (§2.3). */
  lowConfidence: boolean
}

export type Censored = 'none' | 'left' | 'right'

/** Result of one ascending run within a cell (§5). */
export interface RunRecord {
  startLevelDb: number
  rawLevelDb: number
  correctedLevelDb: number
  reactionTimeMs: number
  censored: Censored
  isCatch: boolean
  falseAlarm: boolean
  discardedOutlier: boolean
}

/** Aggregated threshold for one (frequency, ear) cell (§8). */
export interface CellResult {
  freq: number
  ear: Ear
  censored: Censored
  /** Numeric iff censored === 'none', else null. */
  thresholdDb: number | null
  sd: number | null
  /** The ceiling/floor bound iff censored !== 'none', else null. */
  boundDb: number | null
  runRecords: RunRecord[]
  catchTrials: number
  falseAlarms: number
  lowConfidence: boolean
}
