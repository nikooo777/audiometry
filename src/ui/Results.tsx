import { useEffect, useMemo, useRef, useState } from 'react'
import { ResultsChart } from './Chart.tsx'
import type { Session } from '../storage/schema.ts'
import { saveSession, exportSessionJson, type SaveResult } from '../storage/store.ts'
import { downloadText, downloadSvgAsPng, sessionToCsv } from '../storage/export.ts'
import { relativeThresholdDb } from '../engine/calibration.ts'
import type { CellResult } from '../engine/types.ts'

function asymmetry(left: CellResult[], right: CellResult[], session: Session) {
  const byFreqR = new Map(right.filter((c) => c.thresholdDb !== null).map((c) => [c.freq, c]))
  const diffs: number[] = []
  for (const l of left) {
    if (l.thresholdDb === null) continue
    const r = byFreqR.get(l.freq)
    if (!r || r.thresholdDb === null) continue
    const dl = relativeThresholdDb(l.thresholdDb, session.calibration)
    const dr = relativeThresholdDb(r.thresholdDb, session.calibration)
    diffs.push(Math.abs(dl - dr))
  }
  if (diffs.length === 0) return null
  return {
    mean: diffs.reduce((a, b) => a + b, 0) / diffs.length,
    max: Math.max(...diffs),
    n: diffs.length,
  }
}

export function Results({
  session, onRestart, onViewHistory,
}: {
  session: Session
  onRestart: () => void
  onViewHistory: () => void
}) {
  const svgRef = useRef<SVGSVGElement>(null)
  const [saveResult, setSaveResult] = useState<SaveResult | null>(null)

  useEffect(() => {
    setSaveResult(saveSession(session))
  }, [session])

  const left = useMemo(() => session.monaural.filter((c) => c.ear === 'left'), [session])
  const right = useMemo(() => session.monaural.filter((c) => c.ear === 'right'), [session])
  const asym = useMemo(() => asymmetry(left, right, session), [left, right, session])

  const totalFalseAlarms = session.reliability.binaural.falseAlarms + session.reliability.monaural.falseAlarms
  const totalCatch = session.reliability.binaural.catchTrials + session.reliability.monaural.catchTrials

  return (
    <div className="panel grid">
      <h2>Results</h2>
      <p className="disclaimer">
        Relative sensitivity, not clinical dB HL. System- and hardware-dependent; not a diagnosis.
        Shaded yellow = low-confidence bands (&lt;20 Hz / &gt;12.5 kHz, where the EQ curve is
        extrapolated and transducers are unreliable); arrows = censored
        (▲ not heard at ceiling, ▼ heard at floor).
      </p>

      <ResultsChart
        svgRef={svgRef}
        cal={session.calibration}
        effectiveTopHz={session.effectiveTopHz}
        requestedTopHz={session.requestedTopHz}
        series={[
          { label: 'binaural', color: '#5aa9ff', cells: session.binaural },
          { label: 'left', color: '#38d39f', cells: left },
          { label: 'right', color: '#ffcc66', cells: right },
        ]}
      />
      <div className="row" style={{ gap: '1.25rem' }}>
        <LegendDot color="#5aa9ff" label="binaural" />
        <LegendDot color="#38d39f" label="left" />
        <LegendDot color="#ffcc66" label="right" />
      </div>

      <div className="row" style={{ gap: '1rem' }}>
        {asym && (
          <span className="tag">
            interaural asymmetry: mean {asym.mean.toFixed(1)} dB, max {asym.max.toFixed(1)} dB (n={asym.n})
          </span>
        )}
        <span className="tag">catch trials: {totalCatch}</span>
        <span className={totalFalseAlarms > 0 ? 'tag warn' : 'tag'}>false alarms: {totalFalseAlarms}</span>
      </div>

      {saveResult && !saveResult.ok && (
        <p className="disclaimer">⚠ {saveResult.message} (Use “Export JSON” below.)</p>
      )}
      {saveResult?.ok && <p className="muted">Saved to local history.</p>}

      <div className="row">
        <button onClick={() => downloadText(`audiometer-${session.id}.json`, exportSessionJson(session), 'application/json')}>
          Export JSON
        </button>
        <button onClick={() => downloadText(`audiometer-${session.id}.csv`, sessionToCsv(session), 'text/csv')}>
          Export CSV
        </button>
        <button onClick={() => svgRef.current && downloadSvgAsPng(svgRef.current, `audiometer-${session.id}.png`)}>
          Export PNG
        </button>
        <button onClick={onViewHistory}>History / compare</button>
        <button className="primary" onClick={onRestart}>New test</button>
      </div>
    </div>
  )
}

function LegendDot({ color, label }: { color: string; label: string }) {
  return (
    <span className="row" style={{ gap: 6 }}>
      <span style={{ width: 12, height: 12, borderRadius: 999, background: color, display: 'inline-block' }} />
      {label}
    </span>
  )
}
