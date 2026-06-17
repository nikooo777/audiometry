/**
 * Scan orchestrator (§6, §7). Builds the materialized trial queue, drives one
 * trial at a time through the RunController, applies adaptive bracketing
 * (3→6 runs on spread), interleaves catch trials with bootstrap-prior durations,
 * seeds start levels from prior/neighbor estimates, and aggregates cells.
 *
 * The queue is the authoritative resume state (§8): adaptive extras are appended
 * into the remaining shuffled portion; progress is the queue + a pointer.
 */

import type { CellResult, Ear, FrequencyPoint, RunRecord } from './types.ts'
import { clamp } from '../audio/level.ts'
import { ToneEngine } from '../audio/tone.ts'
import { Prng } from './prng.ts'
import {
  type Calibration,
  ceilingForFreq,
  floorForFreq,
  DYN_RANGE_DB,
} from './calibration.ts'
import { RunController, RAMP_DB_PER_SEC } from './threshold.ts'
import { aggregateCell, hasSettled, MAX_RUNS, MIN_RUNS, median } from './stats.ts'

const SEED_MARGIN_DB = 15
const MIN_SWEEP_DB = 12
const CATCH_EVERY = 6
const BOOTSTRAP_MIN_RESPONSES = 5
/** Sliding window of recent response times that catch-trial durations sample
 *  from, so durations track *recent* trials (longer in sparse HF stretches). */
const RECENT_WINDOW = 15
const CATCH_MAX_SEC = 24
const GAP_MIN_SEC = 0.5
const GAP_MAX_SEC = 1.5

/** Ceiling-escalation for cells not heard at the calibrated ceiling (§5, user
 *  refinement): raise the ceiling a step at a time toward the digital max until
 *  the tone is heard (then bracket it properly) or the max is confirmed silent. */
const ESCALATION_STEP_DB = 10
const ABS_MAX_DBFS = 0
const CONFIRM_SWEEP_DB = 20
/** Hard safety cap on runs per cell (escalation + bracketing combined). */
const MAX_TOTAL_RUNS = 10
/** Probability of inserting a catch trial alongside an appended adaptive run. */
const ADAPTIVE_CATCH_PROB = 1 / CATCH_EVERY

export type QueueKind = 'tone' | 'catch'

export interface QueueEntry {
  id: number
  kind: QueueKind
  freq: number | null
  ear: Ear | null
  runIndex: number | null
  cellKey: string | null
  /** Explicit start level for escalation/confirm runs; null = seed-based. */
  startLevelDb: number | null
}

interface CellMeta {
  freq: number
  ear: Ear
  lowConfidence: boolean
}

/** Full serializable scan state for checkpoint/resume (§8, §9). */
export interface ScanSnapshot {
  prngState: number
  nextId: number
  queue: QueueEntry[]
  nextIndex: number
  runsByCell: Record<string, RunRecord[]>
  scheduledByCell: Record<string, number>
  ceilingByCell: Record<string, number>
  doneCells: string[]
  estimatesByEar: Record<string, Record<string, number>>
  cellMeta: Record<string, CellMeta>
  recentResponseTimesSec: number[]
  catchCount: number
  falseAlarmCount: number
}

export interface ActiveTrial {
  freq: number | null
  ear: Ear | null
  isCatch: boolean
  index: number
  total: number
}

export interface ScanProgress {
  completed: number
  total: number
  cellsCompleted: number
  cellsTotal: number
}

export interface ScanCallbacks {
  onTrialStart?: (t: ActiveTrial) => void
  onProgress?: (p: ScanProgress) => void
  onFalseAlarm?: () => void
}

function cellKeyOf(freq: number, ear: Ear): string {
  return `${freq}:${ear}`
}

const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

export class Scan {
  private readonly ctx: AudioContext
  private readonly engine: ToneEngine
  private readonly cal: Calibration
  private readonly prng: Prng

  private queue: QueueEntry[] = []
  private nextIndex = 0
  private nextId = 0

  private readonly runsByCell = new Map<string, RunRecord[]>()
  private readonly scheduledByCell = new Map<string, number>()
  private readonly ceilingByCell = new Map<string, number>()
  private readonly doneCells = new Set<string>()
  private readonly estimatesByEar = new Map<Ear, Map<number, number>>()
  private readonly cellMeta = new Map<string, CellMeta>()
  private recentResponseTimesSec: number[] = []
  private catchCount = 0
  private falseAlarmCount = 0

  private active: RunController | null = null
  private aborted = false
  private paused = false
  private resumeWaiters: Array<() => void> = []
  private readonly cb: ScanCallbacks

  constructor(
    ctx: AudioContext,
    engine: ToneEngine,
    cal: Calibration,
    points: FrequencyPoint[],
    ears: Ear[],
    seed: string,
    cb: ScanCallbacks = {},
    /** Per-ear starting estimates (e.g. Phase B thresholds seeding Phase C, §7). */
    priorEstimates: Array<{ ear: Ear; freq: number; db: number }> = [],
    /** When present, rehydrate from a checkpoint instead of building fresh (§9). */
    snapshot?: ScanSnapshot,
  ) {
    this.ctx = ctx
    this.engine = engine
    this.cal = cal
    this.cb = cb

    if (snapshot) {
      this.prng = new Prng(snapshot.prngState)
      this.rehydrate(snapshot)
      return
    }

    this.prng = new Prng(seed)
    for (const { ear, freq, db } of priorEstimates) {
      let map = this.estimatesByEar.get(ear)
      if (!map) {
        map = new Map()
        this.estimatesByEar.set(ear, map)
      }
      map.set(freq, db)
    }
    this.buildQueue(points, ears)
  }

  private rehydrate(s: ScanSnapshot): void {
    this.nextId = s.nextId
    this.queue = s.queue
    this.nextIndex = s.nextIndex
    this.recentResponseTimesSec = s.recentResponseTimesSec
    this.catchCount = s.catchCount
    this.falseAlarmCount = s.falseAlarmCount
    for (const [k, v] of Object.entries(s.runsByCell)) this.runsByCell.set(k, v)
    for (const [k, v] of Object.entries(s.scheduledByCell)) this.scheduledByCell.set(k, v)
    for (const [k, v] of Object.entries(s.ceilingByCell)) this.ceilingByCell.set(k, v)
    for (const k of s.doneCells) this.doneCells.add(k)
    for (const [k, v] of Object.entries(s.cellMeta)) this.cellMeta.set(k, v)
    for (const [ear, m] of Object.entries(s.estimatesByEar)) {
      const map = new Map<number, number>()
      for (const [f, db] of Object.entries(m)) map.set(Number(f), db)
      this.estimatesByEar.set(ear as Ear, map)
    }
  }

  snapshot(): ScanSnapshot {
    const obj = <V>(map: Map<string, V>): Record<string, V> => Object.fromEntries(map)
    const estimates: Record<string, Record<string, number>> = {}
    for (const [ear, m] of this.estimatesByEar) estimates[ear] = Object.fromEntries(m)
    return {
      prngState: this.prng.getState(),
      nextId: this.nextId,
      queue: this.queue,
      nextIndex: this.nextIndex,
      runsByCell: obj(this.runsByCell),
      scheduledByCell: obj(this.scheduledByCell),
      ceilingByCell: obj(this.ceilingByCell),
      doneCells: [...this.doneCells],
      estimatesByEar: estimates,
      cellMeta: obj(this.cellMeta),
      recentResponseTimesSec: this.recentResponseTimesSec,
      catchCount: this.catchCount,
      falseAlarmCount: this.falseAlarmCount,
    }
  }

  private buildQueue(points: FrequencyPoint[], ears: Ear[]): void {
    // One run per cell up front; further runs (bracketing or ceiling escalation)
    // are appended adaptively and re-shuffled into the remaining queue. This
    // keeps a cell's runs spread out (blinding) and avoids burning fixed sweeps
    // on frequencies that turn out to be inaudible.
    const tone: QueueEntry[] = []
    for (const p of points) {
      for (const ear of ears) {
        const key = cellKeyOf(p.hz, ear)
        this.cellMeta.set(key, { freq: p.hz, ear, lowConfidence: p.lowConfidence })
        this.scheduledByCell.set(key, 1)
        this.runsByCell.set(key, [])
        this.ceilingByCell.set(key, ceilingForFreq(this.cal, p.hz))
        tone.push({ id: this.nextId++, kind: 'tone', freq: p.hz, ear, runIndex: 0, cellKey: key, startLevelDb: null })
      }
    }
    this.prng.shuffle(tone)

    const withCatch: QueueEntry[] = []
    for (let i = 0; i < tone.length; i++) {
      withCatch.push(tone[i])
      if ((i + 1) % CATCH_EVERY === 0) withCatch.push(this.makeCatchEntry())
    }
    this.queue = withCatch
  }

  private makeCatchEntry(): QueueEntry {
    return { id: this.nextId++, kind: 'catch', freq: null, ear: null, runIndex: null, cellKey: null, startLevelDb: null }
  }

  get cellsTotal(): number {
    return this.cellMeta.size
  }

  tap(): void {
    this.active?.tap()
  }

  /** Abandon the current sweep and re-run the same trial fresh (§5 escape hatch). */
  restartCurrent(): void {
    this.active?.cancel()
  }

  pause(): void {
    this.paused = true
    // Silence and drop the in-flight trial; it will re-run fresh on resume.
    this.active?.cancel()
  }

  resume(): void {
    this.paused = false
    const waiters = this.resumeWaiters
    this.resumeWaiters = []
    waiters.forEach((w) => w())
  }

  abort(): void {
    this.aborted = true
    this.active?.cancel()
    this.resume()
  }

  private waitIfPaused(): Promise<void> {
    if (!this.paused) return Promise.resolve()
    return new Promise<void>((r) => this.resumeWaiters.push(r))
  }

  async run(): Promise<CellResult[]> {
    while (this.nextIndex < this.queue.length && !this.aborted) {
      await this.waitIfPaused()
      if (this.aborted) break

      const entry = this.queue[this.nextIndex]
      this.cb.onTrialStart?.({
        freq: entry.freq,
        ear: entry.ear,
        isCatch: entry.kind === 'catch',
        index: this.nextIndex,
        total: this.queue.length,
      })

      const record = await this.runTrial(entry)
      if (record === null) {
        // Trial was cancelled (pause or abort). Don't record or advance — on
        // resume the same entry re-runs from scratch.
        if (this.aborted) break
        continue
      }
      this.recordResult(entry, record)
      this.nextIndex++

      // Draw the gap BEFORE the checkpoint so the snapshot captures this PRNG
      // draw — a resume then continues the random stream bit-identically.
      const gap = GAP_MIN_SEC + this.prng.next() * (GAP_MAX_SEC - GAP_MIN_SEC)
      this.cb.onProgress?.({
        completed: this.nextIndex,
        total: this.queue.length,
        cellsCompleted: this.doneCells.size,
        cellsTotal: this.cellMeta.size,
      })
      await delay(gap * 1000)
    }

    return this.aggregateAll()
  }

  private runTrial(entry: QueueEntry): Promise<RunRecord | null> {
    if (entry.kind === 'catch') {
      const spec = {
        freq: 1000,
        ear: 'both' as Ear,
        isCatch: true,
        startLevelDb: 0,
        ceilingDb: 0,
        rtEstimateMs: this.cal.rtEstimateMs,
        catchDurationSec: this.sampleCatchDuration(),
      }
      this.active = new RunController(this.ctx, this.engine, spec)
      return this.active.start()
    }

    const freq = entry.freq!
    const ear = entry.ear!
    const key = entry.cellKey!
    const ceiling = this.ceilingByCell.get(key)!
    const floor = floorForFreq(this.cal, freq)
    const startLevel =
      entry.startLevelDb !== null
        ? clamp(entry.startLevelDb, floor, ceiling - 1)
        : this.computeStartLevel(key, freq, ear, ceiling, floor)

    this.active = new RunController(this.ctx, this.engine, {
      freq,
      ear,
      isCatch: false,
      startLevelDb: startLevel,
      ceilingDb: ceiling,
      rtEstimateMs: this.cal.rtEstimateMs,
      catchDurationSec: 0,
    })
    return this.active.start()
  }

  get reliability(): { catchTrials: number; falseAlarms: number } {
    return { catchTrials: this.catchCount, falseAlarms: this.falseAlarmCount }
  }

  private computeStartLevel(
    key: string,
    freq: number,
    ear: Ear,
    ceiling: number,
    floor: number,
  ): number {
    const seed = this.cellEstimate(key) ?? this.neighborEstimate(freq, ear)
    // Unseeded: sweep the full range from the floor (§5). Seeded: start ~20 dB
    // below the estimate, clamped to the floor.
    if (seed === null) return floor
    return clamp(seed - SEED_MARGIN_DB, floor, ceiling - MIN_SWEEP_DB)
  }

  private cellEstimate(key: string): number | null {
    const runs = this.runsByCell.get(key) ?? []
    const levels = runs
      .filter((r) => !r.isCatch && r.censored === 'none')
      .map((r) => r.correctedLevelDb)
    return levels.length > 0 ? median(levels) : null
  }

  private neighborEstimate(freq: number, ear: Ear): number | null {
    const map = this.estimatesByEar.get(ear)
    if (!map || map.size === 0) return null
    let best: number | null = null
    let bestDist = Infinity
    for (const [f, est] of map) {
      const d = Math.abs(Math.log2(f) - Math.log2(freq))
      if (d < bestDist) {
        bestDist = d
        best = est
      }
    }
    return best
  }

  private sampleCatchDuration(): number {
    if (this.recentResponseTimesSec.length >= BOOTSTRAP_MIN_RESPONSES) {
      const pick = this.recentResponseTimesSec[
        Math.floor(this.prng.next() * this.recentResponseTimesSec.length)
      ]
      return clamp(pick * (0.85 + this.prng.next() * 0.3), 1.0, CATCH_MAX_SEC)
    }
    // Bootstrap fallback (rarely hit — the window fills before the first catch):
    // RT + the expected time-to-threshold for a roughly mid-range sweep.
    const prior = this.cal.rtEstimateMs / 1000 + DYN_RANGE_DB / (2 * RAMP_DB_PER_SEC)
    return clamp(prior * (0.8 + this.prng.next() * 0.4), 2, 14)
  }

  private recordResult(entry: QueueEntry, record: RunRecord): void {
    if (record.isCatch) {
      this.catchCount++
      if (record.falseAlarm) {
        this.falseAlarmCount++
        this.cb.onFalseAlarm?.()
      }
      return
    }

    const key = entry.cellKey!
    const list = this.runsByCell.get(key)!
    list.push(record)

    // Feed the recent-duration window with every trial that actually took time —
    // responded ('none') and right-censored (long sweeps to the ceiling). This
    // keeps catch-trial durations matched to the *current region's* pace (long in
    // sparse high-frequency stretches), not just to early fast responses. Skip
    // left-censored runs (heard immediately ⇒ ~0 s, unrepresentative).
    if (record.censored !== 'left' && Number.isFinite(record.startLevelDb)) {
      const durSec = (record.rawLevelDb - record.startLevelDb) / RAMP_DB_PER_SEC
      if (Number.isFinite(durSec) && durSec > 0) {
        this.recentResponseTimesSec.push(durSec)
        if (this.recentResponseTimesSec.length > RECENT_WINDOW) this.recentResponseTimesSec.shift()
      }
    }

    this.advanceCell(key)
  }

  /**
   * Decide what a cell needs next (§5 + ceiling escalation). Heard → bracket to
   * MIN..MAX runs on spread. Not heard at the current ceiling → raise the ceiling
   * and probe the louder band; once heard, bracket; once the digital max is
   * confirmed silent, finalize as censored.
   */
  private advanceCell(key: string): void {
    if (this.doneCells.has(key)) return
    const runs = this.runsByCell.get(key)!.filter((r) => !r.isCatch)
    const nonCensored = runs.filter((r) => r.censored === 'none')
    const ceiling = this.ceilingByCell.get(key)!
    const atMax = ceiling >= ABS_MAX_DBFS - 1e-9

    if (runs.length >= MAX_TOTAL_RUNS) return this.finalizeCell(key)

    // Enough good runs and the spread has settled → done.
    if (nonCensored.length >= MIN_RUNS && (hasSettled(this.runsByCell.get(key)!) || nonCensored.length >= MAX_RUNS)) {
      return this.finalizeCell(key)
    }

    // Only schedule when nothing is already pending for this cell.
    const pending = this.scheduledByCell.get(key)! - runs.length
    if (pending > 0) return

    // Escalation only applies while the cell has never been heard. Once we have
    // any real detection, a later right-censored run is just a missed tap — treat
    // it as ordinary bracketing rather than probing louder.
    const last = runs[runs.length - 1]
    if (last && last.censored === 'right' && nonCensored.length === 0) {
      if (!atMax) {
        // Escalate: raise the ceiling and sweep only the new louder band.
        const newCeiling = Math.min(ABS_MAX_DBFS, ceiling + ESCALATION_STEP_DB)
        this.ceilingByCell.set(key, newCeiling)
        this.appendRun(key, ceiling)
        return
      }
      // At the digital max: confirm once (guards a missed tap), then finalize.
      const censoredAtMax = runs.filter(
        (r) => r.censored === 'right' && r.rawLevelDb >= ABS_MAX_DBFS - 1e-9,
      ).length
      if (censoredAtMax >= 2) return this.finalizeCell(key)
      this.appendRun(key, ABS_MAX_DBFS - CONFIRM_SWEEP_DB)
      return
    }

    // Heard at least once, but not yet enough non-censored runs → bracket more.
    this.appendRun(key, null)
  }

  private appendRun(key: string, startLevelDb: number | null): void {
    const meta = this.cellMeta.get(key)!
    const scheduled = this.scheduledByCell.get(key)!
    this.scheduledByCell.set(key, scheduled + 1)
    const entry: QueueEntry = {
      id: this.nextId++,
      kind: 'tone',
      freq: meta.freq,
      ear: meta.ear,
      runIndex: scheduled,
      cellKey: key,
      startLevelDb,
    }
    this.spliceIntoRemaining(entry)
    // Keep the catch rate ~1-in-CATCH_EVERY across appended runs too.
    if (this.prng.next() < ADAPTIVE_CATCH_PROB) this.spliceIntoRemaining(this.makeCatchEntry())
  }

  private spliceIntoRemaining(entry: QueueEntry): void {
    const remainingStart = this.nextIndex + 1
    const span = this.queue.length - remainingStart
    const pos = remainingStart + (span > 0 ? Math.floor(this.prng.next() * (span + 1)) : 0)
    this.queue.splice(pos, 0, entry)
  }

  private finalizeCell(key: string): void {
    this.doneCells.add(key)
    this.storeEstimate(key)
  }

  private storeEstimate(key: string): void {
    const meta = this.cellMeta.get(key)!
    const est = this.cellEstimate(key)
    if (est === null) return
    let map = this.estimatesByEar.get(meta.ear)
    if (!map) {
      map = new Map()
      this.estimatesByEar.set(meta.ear, map)
    }
    map.set(meta.freq, est)
  }

  private aggregateAll(): CellResult[] {
    const results: CellResult[] = []
    for (const [key, meta] of this.cellMeta) {
      const runs = this.runsByCell.get(key) ?? []
      const ceiling = this.ceilingByCell.get(key) ?? ceilingForFreq(this.cal, meta.freq)
      const floor = floorForFreq(this.cal, meta.freq)
      results.push(aggregateCell(meta.freq, meta.ear, runs, ceiling, floor, meta.lowConfidence))
    }
    results.sort((a, b) => a.freq - b.freq || a.ear.localeCompare(b.ear))
    return results
  }
}
