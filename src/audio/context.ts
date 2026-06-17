/**
 * AudioContext lifecycle and sample-rate detection (§2.2, §2.5).
 *
 * A 25 kHz tone needs a sample rate above 50 kHz, so we request 96 kHz. The
 * browser may ignore the request and fall back (48 kHz → 24 kHz Nyquist,
 * 44.1 kHz → 22.05 kHz), so we read back the real rate and cap the top testable
 * frequency, leaving a margin below Nyquist for the reconstruction filter.
 */

export const TARGET_TOP_HZ = 25000
export const REQUESTED_SAMPLE_RATE = 96000

/** Fraction of Nyquist we treat as the highest safely-reproducible frequency. */
const NYQUIST_MARGIN = 0.95

export interface AudioEnvironment {
  ctx: AudioContext
  sampleRate: number
  nyquist: number
  /** Highest frequency we will test = min(25 kHz, ~0.95·Nyquist). */
  effectiveTopHz: number
  /** True when hardware forced us below the requested 25 kHz. */
  capped: boolean
}

export function createAudioEnvironment(): AudioEnvironment {
  let ctx: AudioContext
  try {
    ctx = new AudioContext({ sampleRate: REQUESTED_SAMPLE_RATE })
  } catch {
    // Some browsers throw on an unsupported requested rate; fall back.
    ctx = new AudioContext()
  }

  const sampleRate = ctx.sampleRate
  const nyquist = sampleRate / 2
  const effectiveTopHz = Math.min(TARGET_TOP_HZ, Math.floor(nyquist * NYQUIST_MARGIN))
  return {
    ctx,
    sampleRate,
    nyquist,
    effectiveTopHz,
    capped: effectiveTopHz < TARGET_TOP_HZ,
  }
}

/** Must be called from a user gesture (§2.5). */
export async function resumeContext(ctx: AudioContext): Promise<void> {
  if (ctx.state !== 'running') {
    await ctx.resume()
  }
}
