import { useEffect, useRef, useState } from 'react'
import { PlayingTone } from '../audio/tone.ts'
import { eqAttenuationDb } from '../audio/iso226.ts'
import { defaultCalibration, type Calibration } from '../engine/calibration.ts'
import type { Engine } from './engine.ts'

type Phase = 'comfort' | 'sensitive' | 'rt' | 'done'
const RT_ROUNDS = 3
/** A few tones across the most sensitive band (§4 step 5). */
const SENSITIVE_HZ = [2500, 3150, 4000]

export function Calibrate({ engine, onDone }: { engine: Engine; onDone: (c: Calibration) => void }) {
  const [phase, setPhase] = useState<Phase>('comfort')
  const [cal, setCal] = useState<Calibration>(defaultCalibration())
  const toneRef = useRef<PlayingTone | null>(null)

  useEffect(() => {
    if (phase !== 'comfort') return
    const t = engine.tone.play({ hz: 1000, ear: 'both', levelDb: cal.referenceGainDbFS })
    toneRef.current = t
    return () => {
      t.stop()
      if (toneRef.current === t) toneRef.current = null
    }
    // Only (re)start when entering the comfort phase, not on every level change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, engine])

  function setComfort(db: number) {
    setCal((c) => ({ ...c, referenceGainDbFS: db, referenceCeilingDbFS: db }))
    toneRef.current?.setLevelDb(db)
  }

  return (
    <div className="panel grid">
      <h2>Calibration</h2>

      {phase === 'comfort' && (
        <>
          <p>
            A continuous <strong>1 kHz</strong> tone is playing. Adjust it until it's{' '}
            <em>clearly audible but comfortable</em>. This becomes your reference (0 dB on the
            relative scale).
          </p>
          <label>Comfort level: <code>{cal.referenceGainDbFS} dBFS</code></label>
          <input type="range" min={-80} max={0} step={1} value={cal.referenceGainDbFS}
            onChange={(e) => setComfort(Number(e.target.value))} />
          <div className="row">
            <button className="primary" onClick={() => setPhase('sensitive')}>
              Set comfortable level →
            </button>
          </div>
        </>
      )}

      {phase === 'sensitive' && (
        <SensitiveCheck
          engine={engine}
          cal={cal}
          onLowerCeiling={() => setCal((c) => ({ ...c, referenceCeilingDbFS: c.referenceCeilingDbFS - 5 }))}
          onOk={() => setPhase('rt')}
        />
      )}

      {phase === 'rt' && (
        <ReactionProbe
          engine={engine}
          comfortDb={cal.referenceGainDbFS}
          onDone={(rtMs) => {
            const finished = { ...cal, rtEstimateMs: rtMs }
            setCal(finished)
            setPhase('done')
            onDone(finished)
          }}
        />
      )}
    </div>
  )
}

function SensitiveCheck({
  engine, cal, onLowerCeiling, onOk,
}: {
  engine: Engine
  cal: Calibration
  onLowerCeiling: () => void
  onOk: () => void
}) {
  const loudestCeiling = Math.max(
    ...SENSITIVE_HZ.map((hz) => cal.referenceCeilingDbFS + eqAttenuationDb(hz, cal.assumedPhon)),
  )
  function playSensitive() {
    SENSITIVE_HZ.forEach((hz, i) => {
      setTimeout(() => {
        const t = engine.tone.play({
          hz,
          ear: 'both',
          levelDb: cal.referenceCeilingDbFS + eqAttenuationDb(hz, cal.assumedPhon),
        })
        setTimeout(() => t.stop(), 700)
      }, i * 900)
    })
  }
  return (
    <>
      <p>
        Safety check: this plays a few <strong>{SENSITIVE_HZ.join(', ')} Hz</strong> tones, each at
        the <strong>initial calibrated ceiling</strong> for that band (up to{' '}
        <code>{loudestCeiling.toFixed(1)} dBFS</code>, ISO 226 attenuation applied). They should be
        clear but never uncomfortable. (Frequencies you can't hear at this level may later be probed
        louder, toward the digital max.)
      </p>
      <div className="row">
        <button onClick={playSensitive}>▶ Play sensitive-band tone</button>
        <button className="danger" onClick={onLowerCeiling}>Too loud — lower ceiling 5 dB</button>
        <button className="primary" onClick={onOk}>Comfortable →</button>
      </div>
      <p className="muted">Current ceiling: <code>{cal.referenceCeilingDbFS} dBFS</code></p>
    </>
  )
}

function ReactionProbe({
  engine, comfortDb, onDone,
}: {
  engine: Engine
  comfortDb: number
  onDone: (rtMs: number) => void
}) {
  const [round, setRound] = useState(0)
  const [samples, setSamples] = useState<number[]>([])
  const [waiting, setWaiting] = useState(false)
  const startRef = useRef(0)
  // Only count a Space press once the tone is actually sounding — a press during
  // the random pre-tone delay must not register (it would corrupt the RT).
  const armedRef = useRef(false)
  const toneRef = useRef<PlayingTone | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.code !== 'Space' || !armedRef.current) return
      e.preventDefault()
      armedRef.current = false
      const rt = performance.now() - startRef.current
      toneRef.current?.stop()
      toneRef.current = null
      setWaiting(false)
      setSamples((s) => [...s, rt])
      setRound((r) => r + 1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const avg = samples.length ? samples.reduce((a, b) => a + b, 0) / samples.length : 0
  const done = round >= RT_ROUNDS

  function runRound() {
    setWaiting(true)
    const delay = 800 + Math.random() * 2000
    timerRef.current = setTimeout(() => {
      startRef.current = performance.now()
      armedRef.current = true
      toneRef.current = engine.tone.play({ hz: 1000, ear: 'both', levelDb: comfortDb })
    }, delay)
  }

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current)
    toneRef.current?.stop()
  }, [])

  return (
    <>
      <p>
        Reaction-time probe: press <kbd>Space</kbd> the instant you hear each tone. We subtract
        your reaction time from the ascending-sweep thresholds.
      </p>
      <div className="row">
        <span className="tag">round {Math.min(round + (waiting ? 1 : 0), RT_ROUNDS)} / {RT_ROUNDS}</span>
        {samples.length > 0 && <span className="tag">avg {avg.toFixed(0)} ms</span>}
        {waiting && <span className="tag warn">listen… press Space</span>}
      </div>
      <div className="row">
        {!done && !waiting && <button className="primary" onClick={runRound}>
          {round === 0 ? 'Start reaction test' : 'Next tone'}
        </button>}
        {done && <button className="primary" onClick={() => onDone(Math.round(avg))}>
          Use {avg.toFixed(0)} ms — begin scan →
        </button>}
      </div>
    </>
  )
}
