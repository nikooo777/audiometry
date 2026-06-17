import { useMemo, useRef, useState } from 'react'
import { PlayingTone } from '../audio/tone.ts'
import { eqAttenuationDb, isWithinIso226 } from '../audio/iso226.ts'
import { generateFrequencySet } from '../engine/frequencies.ts'
import type { Ear, Resolution } from '../engine/types.ts'
import type { Engine } from './engine.ts'

const MIN_HZ = 10

function hzFromSlider(t: number, topHz: number): number {
  const logMin = Math.log2(MIN_HZ)
  const logMax = Math.log2(topHz)
  return Math.round(Math.pow(2, logMin + t * (logMax - logMin)))
}
function sliderFromHz(hz: number, topHz: number): number {
  const logMin = Math.log2(MIN_HZ)
  const logMax = Math.log2(topHz)
  return (Math.log2(hz) - logMin) / (logMax - logMin)
}

export function Playground({ engine, onBack }: { engine: Engine; onBack: () => void }) {
  const toneRef = useRef<PlayingTone | null>(null)
  const [hz, setHz] = useState(1000)
  const [ear, setEar] = useState<Ear>('both')
  const [levelDb, setLevelDb] = useState(-30)
  const [playing, setPlaying] = useState(false)
  const [resolution, setResolution] = useState<Resolution>('normal')

  const topHz = engine.env.effectiveTopHz
  const freqSet = useMemo(() => generateFrequencySet(resolution, topHz), [resolution, topHz])

  function play() {
    toneRef.current?.stop()
    toneRef.current = engine.tone.play({ hz, ear, levelDb })
    setPlaying(true)
  }
  function stop() {
    toneRef.current?.stop()
    toneRef.current = null
    setPlaying(false)
  }
  function updateHz(next: number) {
    setHz(next)
    if (playing) toneRef.current?.setFrequency(next)
  }
  function updateLevel(next: number) {
    setLevelDb(next)
    if (playing) toneRef.current?.setLevelDb(next)
  }
  function updateEar(next: Ear) {
    setEar(next)
    if (playing) {
      toneRef.current?.stop()
      toneRef.current = engine.tone.play({ hz, ear: next, levelDb })
    }
  }

  return (
    <div className="panel grid">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h3>Tone playground (dev)</h3>
        <button onClick={() => { stop(); onBack() }}>← Back</button>
      </div>
      <label>
        Frequency: <code>{hz} Hz</code>{' '}
        {!isWithinIso226(hz) && <span className="tag warn">outside ISO 226 (extrapolated)</span>}
      </label>
      <input type="range" min={0} max={1} step={0.0005} value={sliderFromHz(hz, topHz)}
        onChange={(e) => updateHz(hzFromSlider(Number(e.target.value), topHz))} />
      <div className="row">
        <input type="number" min={MIN_HZ} max={topHz} value={hz}
          onChange={(e) => updateHz(Math.min(topHz, Math.max(MIN_HZ, Number(e.target.value))))}
          style={{ width: 120 }} />
        <span className="muted">ISO 226 EQ attenuation: <code>{eqAttenuationDb(hz).toFixed(1)} dB</code></span>
      </div>
      <label>Level: <code>{levelDb} dBFS</code></label>
      <input type="range" min={-100} max={0} step={1} value={levelDb}
        onChange={(e) => updateLevel(Number(e.target.value))} />
      <div className="row">
        <span>Ear:</span>
        {(['both', 'left', 'right'] as const).map((e) => (
          <label key={e} className="row" style={{ gap: 4 }}>
            <input type="radio" name="ear" checked={ear === e} onChange={() => updateEar(e)} /> {e}
          </label>
        ))}
      </div>
      <div className="row">
        {!playing ? <button className="primary" onClick={play}>Play</button>
          : <button className="danger" onClick={stop}>Stop</button>}
      </div>
      <div className="row">
        <span>Resolution:</span>
        {(['coarse', 'normal', 'fine'] as const).map((r) => (
          <label key={r} className="row" style={{ gap: 4 }}>
            <input type="radio" name="res" checked={resolution === r} onChange={() => setResolution(r)} /> {r}
          </label>
        ))}
        <span className="tag">{freqSet.points.length} points</span>
        <span className="tag">hash: {freqSet.hash}</span>
      </div>
    </div>
  )
}
