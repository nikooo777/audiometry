/**
 * Pure sine-tone generator with anti-click envelopes (§2.4) and true
 * single-channel routing via a ChannelMergerNode (§7).
 *
 * Every tone is gated with a smooth fade so the broadband click from an abrupt
 * start/stop can't be mistaken for the tone itself. All level changes ramp the
 * GainNode; the oscillator amplitude is never changed directly.
 */

import type { Ear } from '../engine/types.ts'
import { dbfsToGain } from './level.ts'

/** Anti-click fade duration in seconds (~20–50 ms, §12). */
export const FADE_SEC = 0.03

export interface PlayOptions {
  hz: number
  ear: Ear
  /** Initial level in dBFS. */
  levelDb: number
}

/** A handle to a currently-sounding tone. */
export class PlayingTone {
  private readonly ctx: AudioContext
  private readonly osc: OscillatorNode
  private readonly gain: GainNode
  private readonly merger: ChannelMergerNode
  private stopped = false

  constructor(ctx: AudioContext, opts: PlayOptions) {
    this.ctx = ctx
    const now = ctx.currentTime

    this.osc = ctx.createOscillator()
    this.osc.type = 'sine'
    this.osc.frequency.setValueAtTime(opts.hz, now)

    this.gain = ctx.createGain()
    this.gain.gain.setValueAtTime(0, now)

    // Two-channel merger: route the master gain to one or both channels so a
    // monaural tone has zero bleed into the opposite ear (no equal-power pan).
    this.merger = ctx.createChannelMerger(2)
    this.osc.connect(this.gain)
    if (opts.ear === 'both' || opts.ear === 'left') this.gain.connect(this.merger, 0, 0)
    if (opts.ear === 'both' || opts.ear === 'right') this.gain.connect(this.merger, 0, 1)
    this.merger.connect(ctx.destination)

    this.osc.start(now)
    // Target kept ≥ 1e-7 so a chained exponential sweep can ramp from it.
    this.gain.gain.linearRampToValueAtTime(Math.max(dbfsToGain(opts.levelDb), 1e-7), now + FADE_SEC)
  }

  /** Ramp to a new level over `rampSec` seconds. */
  setLevelDb(levelDb: number, rampSec = FADE_SEC): void {
    if (this.stopped) return
    const now = this.ctx.currentTime
    const g = this.gain.gain
    g.cancelScheduledValues(now)
    g.setValueAtTime(Math.max(g.value, 1e-7), now)
    g.linearRampToValueAtTime(Math.max(dbfsToGain(levelDb), 1e-7), now + rampSec)
  }

  /**
   * Ascending sweep to `toDb` over `seconds`, beginning after the constructor's
   * fade-in (§5). The tone was created at the start level, so the gain is mid
   * fade (0 → startGain over FADE_SEC). We chain an exponential ramp onto the
   * end of that fade **without cancelling it**, so there is no abrupt step — and
   * thus no click — even when the start level is loud (escalation runs). The
   * ramp begins at `now + FADE_SEC`; an exponential gain ramp is linear in dB, so
   * the level is `startDb + rate·(elapsed − FADE_SEC)`, which the tap math uses.
   */
  sweepTo(toDb: number, seconds: number): void {
    if (this.stopped) return
    const now = this.ctx.currentTime
    this.gain.gain.exponentialRampToValueAtTime(
      Math.max(dbfsToGain(toDb), 1e-7),
      now + FADE_SEC + seconds,
    )
  }

  setFrequency(hz: number): void {
    if (this.stopped) return
    this.osc.frequency.setValueAtTime(hz, this.ctx.currentTime)
  }

  /** Fade out and stop. Safe to call once. */
  stop(): void {
    if (this.stopped) return
    this.stopped = true
    const now = this.ctx.currentTime
    const g = this.gain.gain
    g.cancelScheduledValues(now)
    g.setValueAtTime(Math.max(g.value, 1e-7), now)
    g.linearRampToValueAtTime(0, now + FADE_SEC)
    this.osc.stop(now + FADE_SEC + 0.02)
  }
}

export class ToneEngine {
  private readonly ctx: AudioContext

  constructor(ctx: AudioContext) {
    this.ctx = ctx
  }

  play(opts: PlayOptions): PlayingTone {
    return new PlayingTone(this.ctx, opts)
  }
}
