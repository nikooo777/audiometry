import { useRef, useState } from 'react'
import {
  createAudioEnvironment,
  resumeContext,
  TARGET_TOP_HZ,
} from '../audio/context.ts'
import { ToneEngine } from '../audio/tone.ts'
import { generateFrequencySet, reconstructFrequencySet, type FrequencySet } from '../engine/frequencies.ts'
import { defaultCalibration, type Calibration } from '../engine/calibration.ts'
import type { ScanSnapshot } from '../engine/scan.ts'
import type { CellResult, Resolution } from '../engine/types.ts'
import type { Phase, PhaseReliability, Session, SessionStatus } from '../storage/schema.ts'
import { deleteSession, exportSessionJson, listSessions, saveSession } from '../storage/store.ts'
import { downloadText } from '../storage/export.ts'
import type { Engine } from './engine.ts'
import { Calibrate } from './Calibrate.tsx'
import { ScanStep } from './ScanStep.tsx'
import { Results } from './Results.tsx'
import { History } from './History.tsx'
import { Playground } from './Playground.tsx'

type Step = 'intro' | 'env' | 'calibrate' | 'scanB' | 'phaseBreak' | 'scanC' | 'results' | 'history' | 'playground'

function newId(): string {
  return `${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`
}

const Disclaimer = () => (
  <p className="disclaimer">
    Not a medical or diagnostic device. It measures your whole playback chain (DAC + transducer +
    ears), not your ears in isolation, and has no access to true sound pressure — results are a
    relative sensitivity map. Use wired headphones in a quiet room.
  </p>
)

const ZERO_REL: PhaseReliability = { catchTrials: 0, falseAlarms: 0 }

export function App() {
  const [step, setStep] = useState<Step>('intro')
  const historyReturnStepRef = useRef<Step>('intro')
  const engineRef = useRef<Engine | null>(null)
  const [hasEngine, setHasEngine] = useState(false)

  const [setupNote, setSetupNote] = useState('')
  const [resolution, setResolution] = useState<Resolution>('normal')
  const [binauralOnly, setBinauralOnly] = useState(false)
  const freqSetRef = useRef<FrequencySet | null>(null)
  const calRef = useRef<Calibration>(defaultCalibration())
  const seedRef = useRef<string>('')
  const sessionIdRef = useRef<string>('')
  const startedAtRef = useRef<number>(0)
  // The device metadata a session is recorded with: the live env for a new test,
  // or the saved session's values on resume.
  const deviceMetaRef = useRef<{ sampleRate: number; effectiveTopHz: number }>({ sampleRate: 0, effectiveTopHz: 0 })
  const binauralRef = useRef<CellResult[]>([])
  const binauralReliabilityRef = useRef<PhaseReliability>({ ...ZERO_REL })
  const resumeSnapshotRef = useRef<ScanSnapshot | null>(null)
  const resumePhaseRef = useRef<Phase | null>(null)

  const [session, setSession] = useState<Session | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [noticeAction, setNoticeAction] = useState<{ label: string; run: () => void } | null>(null)
  // Bumped to remount the active scan step (fresh scan, same calibration).
  const [scanNonce, setScanNonce] = useState(0)
  const [resumable, setResumable] = useState<Session | null>(
    () => listSessions().find((s) => s.status === 'in-progress' && s.progress) ?? null,
  )

  const engine = engineRef.current

  function findResumable(): Session | null {
    return listSessions().find((s) => s.status === 'in-progress' && s.progress) ?? null
  }

  function refreshResumable() {
    setResumable(findResumable())
  }

  function showNotice(message: string) {
    setNotice(message)
    setNoticeAction(null)
  }

  function openHistory() {
    historyReturnStepRef.current = step
    setStep('history')
  }

  function backFromHistory() {
    refreshResumable()
    const target = historyReturnStepRef.current
    setStep(target === 'history' || target === 'playground' ? (session ? 'results' : hasEngine ? 'env' : 'intro') : target)
  }

  function buildSession(opts: {
    status: SessionStatus
    progress: Session['progress']
    binaural: CellResult[]
    monaural: CellResult[]
    reliability: Session['reliability']
    completedAt: number | null
  }): Session {
    const fs = freqSetRef.current!
    return {
      id: sessionIdRef.current,
      startedAt: startedAtRef.current,
      completedAt: opts.completedAt,
      setupNote,
      autoDeviceLabel: '',
      sampleRate: deviceMetaRef.current.sampleRate,
      requestedTopHz: TARGET_TOP_HZ,
      effectiveTopHz: deviceMetaRef.current.effectiveTopHz,
      status: opts.status,
      resolution,
      binauralOnly,
      frequencySet: fs.points.map((p) => p.hz),
      frequencySetHash: fs.hash,
      prngSeed: seedRef.current,
      calibration: calRef.current,
      progress: opts.progress,
      binaural: opts.binaural,
      monaural: opts.monaural,
      reliability: opts.reliability,
    }
  }

  function checkpoint(phase: Phase, snapshot: ScanSnapshot) {
    if (!engineRef.current || !freqSetRef.current) return
    resumePhaseRef.current = phase
    resumeSnapshotRef.current = snapshot
    const phaseRel: PhaseReliability = {
      catchTrials: snapshot.catchCount,
      falseAlarms: snapshot.falseAlarmCount,
    }
    const inProgress = buildSession({
      status: 'in-progress',
      progress: { phase, snapshot },
      binaural: binauralRef.current,
      monaural: [],
      reliability: {
        binaural: phase === 'binaural' ? phaseRel : binauralReliabilityRef.current,
        monaural: phase === 'monaural' ? phaseRel : { ...ZERO_REL },
      },
      completedAt: null,
    })
    const result = saveSession(inProgress)
    if (!result.ok) {
      setNotice(
        (result.message ?? 'Could not save a checkpoint.') +
          ' Export your progress now — re-importing it on the History screen lets you resume.',
      )
      setNoticeAction({
        label: 'Export progress (JSON)',
        run: () =>
          downloadText(
            `audiometer-${inProgress.id}-progress.json`,
            exportSessionJson(inProgress),
            'application/json',
          ),
      })
    }
  }

  async function startAudio() {
    const env = createAudioEnvironment()
    await resumeContext(env.ctx)
    engineRef.current = { env, tone: new ToneEngine(env.ctx) }
    deviceMetaRef.current = { sampleRate: env.sampleRate, effectiveTopHz: env.effectiveTopHz }
    setHasEngine(true)
    setStep('env')
  }

  async function resumeSession(target: Session | null = resumable) {
    if (!target || !target.progress) return
    const env = createAudioEnvironment()
    await resumeContext(env.ctx)

    // The saved scan may have tested frequencies this device can no longer
    // reproduce (lower sample rate) — those queued cells would alias. Block.
    if (env.effectiveTopHz < target.effectiveTopHz) {
      void env.ctx.close()
      showNotice(
        `This device tops out at ${env.effectiveTopHz} Hz, but the saved test reached ${target.effectiveTopHz} Hz. ` +
          `Resume on the original hardware, or start a new test.`,
      )
      return
    }
    if (env.sampleRate !== target.sampleRate) {
      showNotice(
        `Audio sample rate (${env.sampleRate} Hz) differs from the saved session (${target.sampleRate} Hz) — ` +
          `thresholds may be less comparable.`,
      )
    }

    engineRef.current = { env, tone: new ToneEngine(env.ctx) }
    // Keep recorded metadata consistent with the saved frequency set / cap.
    deviceMetaRef.current = { sampleRate: target.sampleRate, effectiveTopHz: target.effectiveTopHz }
    setHasEngine(true)

    setResolution(target.resolution)
    setBinauralOnly(target.binauralOnly)
    setSetupNote(target.setupNote)
    calRef.current = target.calibration
    seedRef.current = target.prngSeed
    sessionIdRef.current = target.id
    startedAtRef.current = target.startedAt
    freqSetRef.current = reconstructFrequencySet(
      target.frequencySet,
      target.resolution,
      target.effectiveTopHz,
      target.frequencySetHash,
    )
    binauralRef.current = target.binaural
    binauralReliabilityRef.current = target.reliability.binaural
    resumeSnapshotRef.current = target.progress.snapshot
    resumePhaseRef.current = target.progress.phase
    setResumable(null)
    setStep(target.progress.phase === 'binaural' ? 'scanB' : 'scanC')
  }

  function beginCalibration() {
    if (!engine) return
    freqSetRef.current = generateFrequencySet(resolution, engine.env.effectiveTopHz)
    setStep('calibrate')
  }

  function onCalibrated(cal: Calibration) {
    calRef.current = cal
    sessionIdRef.current = newId()
    seedRef.current = newId()
    startedAtRef.current = Date.now()
    resumeSnapshotRef.current = null
    resumePhaseRef.current = null
    setStep('scanB')
  }

  function finalize(monaural: CellResult[], monauralReliability: PhaseReliability) {
    if (!engineRef.current || !freqSetRef.current) return
    const s = buildSession({
      status: 'complete',
      progress: null,
      binaural: binauralRef.current,
      monaural,
      reliability: { binaural: binauralReliabilityRef.current, monaural: monauralReliability },
      completedAt: Date.now(),
    })
    setSession(s)
    setStep('results')
  }

  function onBinauralDone(results: CellResult[], reliability: PhaseReliability) {
    binauralRef.current = results
    binauralReliabilityRef.current = reliability
    // Past the binaural phase — any resume snapshot was for it, so clear it.
    resumeSnapshotRef.current = null
    resumePhaseRef.current = null
    if (binauralOnly) finalize([], { ...ZERO_REL })
    else setStep('phaseBreak')
  }

  function onMonauralDone(results: CellResult[], reliability: PhaseReliability) {
    finalize(results, reliability)
  }

  /** Re-run the current scan phase from scratch (same calibration) — used when a
   *  scan is unreliable (e.g. high false-alarm rate). */
  function restartScan() {
    resumeSnapshotRef.current = null
    resumePhaseRef.current = null
    setScanNonce((n) => n + 1)
  }

  function restart() {
    // Only discard an unfinished checkpoint — never a completed result (the
    // post-results "New test" button also calls this).
    const stored = listSessions().find((s) => s.id === sessionIdRef.current)
    if (stored && stored.status === 'in-progress') deleteSession(sessionIdRef.current)
    binauralRef.current = []
    resumeSnapshotRef.current = null
    resumePhaseRef.current = null
    setSession(null)
    setStep(hasEngine ? 'env' : 'intro')
  }

  return (
    <div className="app">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h1>Audiometer</h1>
        {step !== 'history' && step !== 'playground' && (
          <button onClick={openHistory}>History</button>
        )}
      </div>

      {notice && (
        <div className="panel" style={{ borderColor: 'var(--warn)' }}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <span className="disclaimer" style={{ border: 'none', paddingLeft: 0 }}>⚠ {notice}</span>
            <div className="row">
              {noticeAction && (
                <button className="primary" onClick={noticeAction.run}>{noticeAction.label}</button>
              )}
              <button onClick={() => { setNotice(null); setNoticeAction(null) }}>Dismiss</button>
            </div>
          </div>
        </div>
      )}

      {step === 'intro' && (
        <div className="panel grid">
          <p className="muted">
            Map your relative hearing sensitivity from 10 Hz to 25 kHz with pure sine tones and
            repeated blind threshold tests.
          </p>
          <Disclaimer />
          {resumable && (
            <p className="muted">
              You have an unfinished test from{' '}
              {new Date(resumable.startedAt).toLocaleString()} (
              {resumable.progress?.phase === 'binaural' ? 'binaural' : 'monaural'} phase).
            </p>
          )}
          <p>Audio starts on click (browser autoplay policy) and requests a 96 kHz context.</p>
          <div className="row">
            <button className="primary" onClick={startAudio}>Start new test</button>
            {resumable && <button onClick={() => void resumeSession()}>Resume unfinished test</button>}
          </div>
        </div>
      )}

      {step === 'env' && engine && (
        <div className="panel grid">
          <h2>Environment &amp; setup</h2>
          <Disclaimer />
          <ul className="muted">
            <li>Use wired headphones; remove any system EQ, spatial audio, or volume normalization.</li>
            <li>Set a fixed OS volume and don't change it during the test.</li>
            <li>Find a quiet room.</li>
          </ul>
          <div className="row">
            <span className="tag">sampleRate: {engine.env.sampleRate} Hz</span>
            <span className="tag">top testable: {engine.env.effectiveTopHz} Hz</span>
            {engine.env.capped && <span className="tag warn">capped below 25 kHz — hardware isn't 96 kHz</span>}
          </div>
          <label>
            Setup note (your hardware — used to compare sessions on the same gear):
            <input
              type="text"
              value={setupNote}
              placeholder="e.g. Sennheiser HD600 + Topping DAC"
              onChange={(e) => setSetupNote(e.target.value)}
              style={{ width: '100%', marginTop: 4, padding: '0.4rem', background: 'var(--panel-2)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 6 }}
            />
          </label>
          <div className="row">
            <span>Resolution:</span>
            {(['coarse', 'normal', 'fine'] as const).map((r) => (
              <label key={r} className="row" style={{ gap: 4 }}>
                <input type="radio" name="res" checked={resolution === r} onChange={() => setResolution(r)} /> {r}
              </label>
            ))}
            <span className="tag">{generateFrequencySet(resolution, engine.env.effectiveTopHz).points.length} frequencies</span>
          </div>
          <label className="row" style={{ gap: 6 }}>
            <input type="checkbox" checked={binauralOnly} onChange={(e) => setBinauralOnly(e.target.checked)} />
            Binaural only — skip the per-ear (left/right) phase (≈⅓ the time, no asymmetry)
          </label>
          <div className="row">
            <button className="primary" onClick={beginCalibration}>Begin calibration →</button>
            <button onClick={() => setStep('playground')}>Tone playground (dev)</button>
          </div>
        </div>
      )}

      {step === 'calibrate' && engine && <Calibrate engine={engine} onDone={onCalibrated} />}

      {step === 'scanB' && engine && freqSetRef.current && (
        <ScanStep
          key={`scanB-${scanNonce}`}
          engine={engine}
          cal={calRef.current}
          points={freqSetRef.current.points}
          ears={['both']}
          seed={`${seedRef.current}:B:${scanNonce}`}
          phaseLabel="Phase B — binaural scan (both ears)"
          resumeSnapshot={resumePhaseRef.current === 'binaural' ? resumeSnapshotRef.current ?? undefined : undefined}
          onComplete={onBinauralDone}
          onCheckpoint={(snap) => checkpoint('binaural', snap)}
          onRestartScan={restartScan}
          onAbort={restart}
        />
      )}

      {step === 'phaseBreak' && (
        <div className="panel grid">
          <h2>Phase B complete</h2>
          <p className="muted">
            The binaural scan is done and saved. Next is the per-ear phase (left &amp; right) — the
            longer half. Take a break if you like; your progress is saved either way.
          </p>
          <div className="row">
            <button className="primary" onClick={() => setStep('scanC')}>Continue to per-ear phase →</button>
          </div>
        </div>
      )}

      {step === 'scanC' && engine && freqSetRef.current && (
        <ScanStep
          key={`scanC-${scanNonce}`}
          engine={engine}
          cal={calRef.current}
          points={freqSetRef.current.points}
          ears={['left', 'right']}
          seed={`${seedRef.current}:C:${scanNonce}`}
          phaseLabel="Phase C — monaural scan (left & right)"
          priorEstimates={binauralRef.current
            .filter((c) => c.thresholdDb !== null)
            .flatMap((c) => [
              { ear: 'left' as const, freq: c.freq, db: c.thresholdDb! },
              { ear: 'right' as const, freq: c.freq, db: c.thresholdDb! },
            ])}
          resumeSnapshot={resumePhaseRef.current === 'monaural' ? resumeSnapshotRef.current ?? undefined : undefined}
          onComplete={onMonauralDone}
          onCheckpoint={(snap) => checkpoint('monaural', snap)}
          onRestartScan={restartScan}
          onAbort={restart}
        />
      )}

      {step === 'results' && session && (
        <Results session={session} onRestart={restart} onViewHistory={openHistory} />
      )}

      {step === 'history' && (
        <History
          onBack={backFromHistory}
          onSessionsChanged={refreshResumable}
          onResume={(s) => void resumeSession(s)}
        />
      )}

      {step === 'playground' && engine && (
        <Playground engine={engine} onBack={() => setStep('env')} />
      )}
    </div>
  )
}
