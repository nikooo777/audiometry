import { useEffect, useRef, useState } from 'react'
import { Scan, type ActiveTrial, type ScanProgress, type ScanSnapshot } from '../engine/scan.ts'
import type { Calibration } from '../engine/calibration.ts'
import type { CellResult, Ear, FrequencyPoint } from '../engine/types.ts'
import type { PhaseReliability } from '../storage/schema.ts'
import type { Engine } from './engine.ts'

interface ScanStepProps {
  engine: Engine
  cal: Calibration
  points: FrequencyPoint[]
  ears: Ear[]
  seed: string
  phaseLabel: string
  priorEstimates?: Array<{ ear: Ear; freq: number; db: number }>
  resumeSnapshot?: ScanSnapshot
  onComplete: (results: CellResult[], reliability: PhaseReliability) => void
  onCheckpoint?: (snapshot: ScanSnapshot) => void
  onRestartScan?: () => void
  onAbort: () => void
}

/** Periodic "take a break" reminder for the long scan (§9). */
const BREAK_INTERVAL_MS = 12 * 60 * 1000

export function ScanStep(props: ScanStepProps) {
  const { engine, cal, points, ears, seed, phaseLabel } = props
  const [progress, setProgress] = useState<ScanProgress | null>(null)
  const [active, setActive] = useState<ActiveTrial | null>(null)
  const [reliability, setReliability] = useState({ catchTrials: 0, falseAlarms: 0 })
  const [paused, setPaused] = useState(false)
  const [flash, setFlash] = useState(false)
  const [breakDue, setBreakDue] = useState(false)

  const scanRef = useRef<Scan | null>(null)
  const onCompleteRef = useRef(props.onComplete)
  onCompleteRef.current = props.onComplete
  const onCheckpointRef = useRef(props.onCheckpoint)
  onCheckpointRef.current = props.onCheckpoint
  const startTimeRef = useRef(performance.now())

  useEffect(() => {
    const scan = new Scan(
      engine.env.ctx, engine.tone, cal, points, ears, seed,
      {
        onTrialStart: setActive,
        onProgress: (p) => {
          setProgress(p)
          setReliability(scan.reliability)
          onCheckpointRef.current?.(scan.snapshot())
        },
      },
      props.priorEstimates ?? [],
      props.resumeSnapshot,
    )
    scanRef.current = scan
    startTimeRef.current = performance.now()
    let cancelled = false
    scan.run().then((results) => {
      if (!cancelled) onCompleteRef.current(results, scan.reliability)
    })
    return () => {
      cancelled = true
      scan.abort()
    }
    // Re-run only when the phase (seed) changes — other inputs are stable per phase.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed])

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.code !== 'Space') return
      e.preventDefault()
      scanRef.current?.tap()
      setFlash(true)
      setTimeout(() => setFlash(false), 120)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    const id = setInterval(() => setBreakDue(true), BREAK_INTERVAL_MS)
    return () => clearInterval(id)
  }, [])

  function togglePause() {
    if (!scanRef.current) return
    if (paused) {
      scanRef.current.resume()
      setPaused(false)
    } else {
      scanRef.current.pause()
      setPaused(true)
    }
  }

  const pct = progress ? Math.round((progress.completed / progress.total) * 100) : 0
  const faRate = reliability.catchTrials > 0 ? reliability.falseAlarms / reliability.catchTrials : 0
  // Warn once enough catch trials have run and the rate is implausibly high.
  const highFalseAlarms = reliability.catchTrials >= 4 && faRate > 0.33
  const etaMin = (() => {
    if (!progress || progress.completed === 0) return null
    const elapsedMs = performance.now() - startTimeRef.current
    const perTrial = elapsedMs / progress.completed
    const remaining = progress.total - progress.completed
    return Math.max(0, Math.round((perTrial * remaining) / 60000))
  })()

  return (
    <div className="panel grid">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2>{phaseLabel}</h2>
        <div className="row">
          <button onClick={togglePause}>{paused ? 'Resume' : 'Pause'}</button>
          <button className="danger" onClick={props.onAbort}>Abort</button>
        </div>
      </div>

      <p>
        Press <kbd>Space</kbd> the moment you hear a tone. You won't be shown which frequency or
        ear is playing — that keeps the test blind. Some trials are silent on purpose.
      </p>

      {breakDue && (
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <span className="disclaimer" style={{ border: 'none', paddingLeft: 0 }}>
            You've been at this a while — feel free to <strong>Pause</strong> for a break; your
            progress is saved.
          </span>
          <button onClick={() => setBreakDue(false)}>Dismiss</button>
        </div>
      )}

      <div
        aria-live="polite"
        style={{
          height: 120,
          borderRadius: 12,
          display: 'grid',
          placeItems: 'center',
          background: flash ? 'var(--accent)' : 'var(--panel-2)',
          border: '1px solid var(--border)',
          transition: 'background 0.1s',
          fontSize: '1.2rem',
        }}
      >
        {paused ? 'Paused' : active ? 'Listening…' : 'Starting…'}
      </div>

      <div className="row" style={{ gap: '1rem' }}>
        <span className="tag">{pct}%</span>
        {progress && (
          <span className="tag">
            {progress.completed} / {progress.total} trials
          </span>
        )}
        {progress && (
          <span className="tag">
            {progress.cellsCompleted} / {progress.cellsTotal} cells
          </span>
        )}
        {etaMin !== null && <span className="tag">~{etaMin} min left</span>}
        {reliability.falseAlarms > 0 && (
          <span className={highFalseAlarms ? 'tag warn' : 'tag'}>
            {reliability.falseAlarms}/{reliability.catchTrials} false alarms
          </span>
        )}
      </div>

      {highFalseAlarms && (
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <span className="disclaimer" style={{ border: 'none', paddingLeft: 0 }}>
            ⚠ You're tapping on a lot of the silent catch trials ({Math.round(faRate * 100)}%). Only
            press when you actually hear a tone, or your thresholds will read too sensitive.
          </span>
          {props.onRestartScan && (
            <button className="danger" onClick={props.onRestartScan}>Restart scan</button>
          )}
        </div>
      )}

      <div style={{ height: 8, background: 'var(--panel-2)', borderRadius: 999 }}>
        <div
          style={{
            width: `${pct}%`,
            height: '100%',
            background: 'var(--accent-2)',
            borderRadius: 999,
            transition: 'width 0.2s',
          }}
        />
      </div>

      <div className="row" style={{ marginTop: 8 }}>
        <button className="primary" style={{ flex: 1 }} onClick={() => scanRef.current?.tap()}>
          I hear it (Space)
        </button>
        <button onClick={() => scanRef.current?.restartCurrent()} title="Distracted? Replay this tone from the start.">
          Restart this tone
        </button>
      </div>
    </div>
  )
}
