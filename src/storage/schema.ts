/**
 * Persisted session schema (§8). Versioned so future migrations are possible.
 * Resume is driven by the materialized `progress.queue` + `nextIndex`, not by
 * replaying the PRNG seed.
 */

import type { CellResult } from '../engine/types.ts'
import type { Calibration } from '../engine/calibration.ts'
import type { ScanSnapshot } from '../engine/scan.ts'
import type { Resolution } from '../engine/types.ts'

export const SCHEMA_VERSION = 1
export const APP_VERSION = '0.1.0'
export const STORAGE_KEY = 'audiometer.sessions.v1'

export type SessionStatus = 'in-progress' | 'complete' | 'aborted'
export type Phase = 'binaural' | 'monaural'

/** Per-phase reliability summary (§5): catch trials presented and false alarms. */
export interface PhaseReliability {
  catchTrials: number
  falseAlarms: number
}

/** Checkpoint for resuming an in-progress scan (§9): which phase + full engine snapshot. */
export interface SessionProgress {
  phase: Phase
  snapshot: ScanSnapshot
}

export interface Session {
  id: string
  startedAt: number
  completedAt: number | null
  setupNote: string
  autoDeviceLabel: string
  sampleRate: number
  requestedTopHz: number
  effectiveTopHz: number
  status: SessionStatus
  resolution: Resolution
  /** When true, only Phase B (binaural) was run; Phase C was skipped (§9). */
  binauralOnly: boolean
  /** The exact Hz list tested (§3) — stored so comparisons line up precisely. */
  frequencySet: number[]
  frequencySetHash: string
  prngSeed: string
  calibration: Calibration
  /** null while scanning; populated when complete (§8). */
  progress: SessionProgress | null
  binaural: CellResult[]
  monaural: CellResult[]
  reliability: { binaural: PhaseReliability; monaural: PhaseReliability }
}

export interface SessionStore {
  schemaVersion: number
  appVersion: string
  sessions: Session[]
}
