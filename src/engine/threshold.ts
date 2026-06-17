/**
 * Single ascending method-of-limits run (§5).
 *
 * The tone sweeps upward from `startLevelDb` at a constant dB/s rate. The user
 * taps the instant they hear it; we record the level at the tap, corrected for
 * reaction time and clamped to [start, ceiling]. If the ramp reaches the ceiling
 * with no tap, the run is right-censored; an immediate tap is left-censored.
 *
 * Catch trials play no tone for a sampled duration; a tap is a false alarm.
 */

import type { Ear, RunRecord } from './types.ts'
import { clamp } from '../audio/level.ts'
import { ToneEngine, PlayingTone, FADE_SEC } from '../audio/tone.ts'

/** Ascending ramp rate (§12, tunable). */
export const RAMP_DB_PER_SEC = 4
/** Hold at the ceiling before declaring "not heard" (right-censored). */
const HOLD_AT_CEILING_SEC = 1.0
/** A tap within this of ramp start ⇒ left-censored (heard immediately). */
const IMMEDIATE_TAP_SEC = 0.25
/** Hard safety cap on a single run regardless of span. */
const MAX_TRIAL_SEC = 30

export interface RunSpec {
  freq: number
  ear: Ear
  isCatch: boolean
  startLevelDb: number
  ceilingDb: number
  rtEstimateMs: number
  /** For catch trials: how long the silent trial lasts (§5 bootstrap). */
  catchDurationSec: number
}

export class RunController {
  private readonly ctx: AudioContext
  private readonly engine: ToneEngine
  private readonly spec: RunSpec
  private tone: PlayingTone | null = null
  private rampStartTime = 0
  private durationSec = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  private resolved = false
  private resolveFn: ((r: RunRecord | null) => void) | null = null

  constructor(ctx: AudioContext, engine: ToneEngine, spec: RunSpec) {
    this.ctx = ctx
    this.engine = engine
    this.spec = spec
  }

  start(): Promise<RunRecord | null> {
    return new Promise<RunRecord | null>((resolve) => {
      this.resolveFn = resolve

      if (this.spec.isCatch) {
        // No tone; just wait out the sampled duration, then resolve clean.
        this.timer = setTimeout(
          () => this.finishCatch(false),
          this.spec.catchDurationSec * 1000,
        )
        return
      }

      const span = Math.max(0, this.spec.ceilingDb - this.spec.startLevelDb)
      this.durationSec = Math.min(span / RAMP_DB_PER_SEC, MAX_TRIAL_SEC)

      this.tone = this.engine.play({
        hz: this.spec.freq,
        ear: this.spec.ear,
        levelDb: this.spec.startLevelDb,
      })
      // The sweep begins after the anti-click fade-in to the start level.
      this.rampStartTime = this.ctx.currentTime + FADE_SEC
      this.tone.sweepTo(this.spec.ceilingDb, this.durationSec)

      const timeoutSec = FADE_SEC + this.durationSec + HOLD_AT_CEILING_SEC
      this.timer = setTimeout(() => this.finishCensored(), timeoutSec * 1000)
    })
  }

  /** Called by the UI when the user signals they heard the tone. */
  tap(): void {
    if (this.resolved) return

    if (this.spec.isCatch) {
      this.finishCatch(true)
      return
    }

    // Elapsed is measured from the sweep start (after the fade-in); a tap during
    // the fade counts as level = start (heard immediately → left-censored).
    const elapsed = this.ctx.currentTime - this.rampStartTime
    const rawLevel = clamp(
      this.spec.startLevelDb + RAMP_DB_PER_SEC * Math.max(0, elapsed),
      this.spec.startLevelDb,
      this.spec.ceilingDb,
    )
    const corrected = clamp(
      rawLevel - RAMP_DB_PER_SEC * (this.spec.rtEstimateMs / 1000),
      this.spec.startLevelDb,
      this.spec.ceilingDb,
    )

    const leftCensored = elapsed <= IMMEDIATE_TAP_SEC
    this.finish({
      startLevelDb: this.spec.startLevelDb,
      rawLevelDb: rawLevel,
      correctedLevelDb: corrected,
      reactionTimeMs: this.spec.rtEstimateMs,
      censored: leftCensored ? 'left' : 'none',
      isCatch: false,
      falseAlarm: false,
      discardedOutlier: false,
    })
  }

  /** Stop the run without a result (pause or teardown). Resolves with null so
   *  the scan can re-run this trial on resume rather than recording a partial. */
  cancel(): void {
    if (this.resolved) return
    this.resolved = true
    this.cleanup()
    this.resolveFn?.(null)
  }

  private finishCensored(): void {
    this.finish({
      startLevelDb: this.spec.startLevelDb,
      rawLevelDb: this.spec.ceilingDb,
      correctedLevelDb: this.spec.ceilingDb,
      reactionTimeMs: this.spec.rtEstimateMs,
      censored: 'right',
      isCatch: false,
      falseAlarm: false,
      discardedOutlier: false,
    })
  }

  private finishCatch(falseAlarm: boolean): void {
    this.finish({
      startLevelDb: NaN,
      rawLevelDb: NaN,
      correctedLevelDb: NaN,
      reactionTimeMs: NaN,
      censored: 'none',
      isCatch: true,
      falseAlarm,
      discardedOutlier: false,
    })
  }

  private finish(record: RunRecord): void {
    if (this.resolved) return
    this.resolved = true
    this.cleanup()
    this.resolveFn?.(record)
  }

  private cleanup(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.tone?.stop()
    this.tone = null
  }
}
