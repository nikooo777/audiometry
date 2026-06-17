import { useMemo, useRef, useState } from 'react'
import { ResultsChart } from './Chart.tsx'
import { listSessions, deleteSession, saveSession, importSessionJson } from '../storage/store.ts'
import type { Session } from '../storage/schema.ts'
import { relativeThresholdDb, type Calibration } from '../engine/calibration.ts'
import type { CellResult } from '../engine/types.ts'

const ZERO_CAL: Calibration = {
  referenceGainDbFS: 0,
  referenceCeilingDbFS: 0,
  assumedPhon: 40,
  rtEstimateMs: 0,
}
const COLORS = ['#5aa9ff', '#38d39f', '#ffcc66', '#ff6b6b', '#b48cff']

/** Rewrite each cell's level to the relative scale so sessions with different
 *  comfort references overlay correctly under a single zero-calibration. */
function toRelativeCells(cells: CellResult[], cal: Calibration): CellResult[] {
  return cells.map((c) => ({
    ...c,
    thresholdDb: c.thresholdDb === null ? null : relativeThresholdDb(c.thresholdDb, cal),
    boundDb: c.boundDb === null ? null : relativeThresholdDb(c.boundDb, cal),
  }))
}

/** The binaural/left/right channels of a single session, matching the Results
 *  view colors. Empty channels (e.g. a binaural-only session) are dropped. */
function channelSeries(s: Session) {
  const left = s.monaural.filter((c) => c.ear === 'left')
  const right = s.monaural.filter((c) => c.ear === 'right')
  return [
    { label: 'binaural', color: '#5aa9ff', cells: toRelativeCells(s.binaural, s.calibration) },
    { label: 'left', color: '#38d39f', cells: toRelativeCells(left, s.calibration) },
    { label: 'right', color: '#ffcc66', cells: toRelativeCells(right, s.calibration) },
  ].filter((c) => c.cells.length > 0)
}

export function History({
  onBack,
  onSessionsChanged,
  onResume,
}: {
  onBack: () => void
  onSessionsChanged?: () => void
  onResume?: (session: Session) => void
}) {
  const [sessions, setSessions] = useState<Session[]>(() => listSessions())
  const [selected, setSelected] = useState<Set<string>>(() => new Set(listSessions().slice(0, 1).map((s) => s.id)))
  const fileRef = useRef<HTMLInputElement>(null)

  function refresh(): Session[] {
    const next = listSessions()
    setSessions(next)
    onSessionsChanged?.()
    return next
  }

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const chosen = sessions.filter((s) => selected.has(s.id))

  const warnings = useMemo(() => {
    if (chosen.length < 2) return []
    const w: string[] = []
    if (chosen.some((s) => !s.setupNote.trim())) {
      w.push("Some selected sessions have no setup note — can't confirm they used the same hardware.")
    } else if (new Set(chosen.map((s) => s.setupNote.trim())).size > 1) {
      w.push('Comparing sessions recorded on different hardware/setup — thresholds may not be comparable.')
    }
    const hashes = new Set(chosen.map((s) => s.frequencySetHash))
    if (hashes.size > 1) w.push('Selected sessions used different frequency sets.')
    return w
  }, [chosen])

  const compareMode = chosen.length > 1
  const series = compareMode
    ? chosen.map((s, i) => ({
        label: new Date(s.startedAt).toLocaleString(),
        color: COLORS[i % COLORS.length],
        cells: toRelativeCells(s.binaural, s.calibration),
      }))
    : chosen.flatMap(channelSeries)

  async function onImport(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    try {
      const session = importSessionJson(await file.text())
      const result = saveSession(session)
      if (!result.ok) throw new Error(result.message ?? 'Could not save imported session.')
      setSelected((prev) => new Set(prev).add(session.id))
      refresh()
    } catch (err) {
      alert(`Import failed: ${(err as Error).message}`)
    }
    e.target.value = ''
  }

  function onDelete(session: Session) {
    const result = deleteSession(session.id)
    if (!result.ok) {
      alert(result.message ?? 'Delete failed.')
      return
    }
    setSelected((p) => {
      const n = new Set(p)
      n.delete(session.id)
      return n
    })
    refresh()
  }

  return (
    <div className="panel grid">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2>History &amp; compare</h2>
        <button onClick={onBack}>← Back</button>
      </div>

      {sessions.length === 0 && <p className="muted">No saved sessions yet.</p>}

      {sessions.length > 0 && (
        <>
          {warnings.map((w) => (
            <p key={w} className="disclaimer">⚠ {w}</p>
          ))}

          {series.length > 0 && (
            <>
              <ResultsChart
                cal={ZERO_CAL}
                effectiveTopHz={Math.max(...chosen.map((s) => s.effectiveTopHz))}
                requestedTopHz={Math.max(...chosen.map((s) => s.requestedTopHz))}
                series={series}
              />
              <p className="muted">
                {compareMode
                  ? 'Overlaying the binaural curve of each selected session.'
                  : 'Showing binaural, left and right channels for this session.'}
              </p>
            </>
          )}

          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.9rem' }}>
            <thead>
              <tr style={{ textAlign: 'left', color: 'var(--muted)' }}>
                <th>show</th><th>date</th><th>setup</th><th>sample rate</th><th>status</th><th></th>
              </tr>
            </thead>
            <tbody>
              {sessions.map((s, i) => (
                <tr key={s.id} style={{ borderTop: '1px solid var(--border)' }}>
                  <td>
                    <input
                      type="checkbox"
                      checked={selected.has(s.id)}
                      onChange={() => toggle(s.id)}
                      style={{ accentColor: COLORS[chosen.findIndex((c) => c.id === s.id) % COLORS.length] || undefined }}
                    />
	                  </td>
	                  <td>{new Date(s.startedAt).toLocaleString()}</td>
	                  <td>{s.setupNote || <span className="muted">—</span>}</td>
                  <td>{s.sampleRate} Hz</td>
                  <td>{s.status}{i === 0 && s.status !== 'complete' ? '' : ''}</td>
                  <td>
                    {s.status === 'in-progress' && s.progress && onResume && (
                      <button className="primary" onClick={() => onResume(s)}>Resume</button>
                    )}{' '}
                    <button
                      className="danger"
                      onClick={() => onDelete(s)}
                    >
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      <div className="row">
        <button onClick={() => fileRef.current?.click()}>Import JSON</button>
        <input ref={fileRef} type="file" accept="application/json" hidden onChange={onImport} />
      </div>
    </div>
  )
}
