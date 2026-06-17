import { useMemo } from 'react'
import type { CellResult } from '../engine/types.ts'
import { relativeThresholdDb, type Calibration } from '../engine/calibration.ts'

interface Series {
  label: string
  color: string
  cells: CellResult[]
}

interface ChartProps {
  cal: Calibration
  series: Series[]
  effectiveTopHz: number
  requestedTopHz: number
  /** Forwarded so the parent can export the SVG to PNG. */
  svgRef?: React.Ref<SVGSVGElement>
}

const W = 920
const H = 460
const M = { top: 20, right: 20, bottom: 44, left: 56 }
const PLOT_W = W - M.left - M.right
const PLOT_H = H - M.top - M.bottom

/** Above the ISO 226 range (and below 20 Hz) the EQ curve is extrapolated and
 *  transducers are unreliable — shaded as low-confidence. Matches frequencies.ts. */
const LOW_CONF_ABOVE = 12500

const X_TICKS = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]

export function ResultsChart({ cal, series, effectiveTopHz, requestedTopHz, svgRef }: ChartProps) {
  const { minHz, maxHz } = useMemo(() => {
    let lo = Infinity
    let hi = -Infinity
    for (const s of series)
      for (const c of s.cells) {
        lo = Math.min(lo, c.freq)
        hi = Math.max(hi, c.freq)
      }
    if (!Number.isFinite(lo)) return { minHz: 10, maxHz: requestedTopHz }
    return { minHz: Math.min(lo, 10), maxHz: Math.max(hi, requestedTopHz) }
  }, [series, requestedTopHz])

  // Data-driven y-domain so escalated thresholds (up to 0 dBFS, i.e. positive
  // relative to the comfort reference) and their censored bounds stay visible.
  const { yMax, yMin, yTicks } = useMemo(() => {
    const rels: number[] = []
    for (const s of series)
      for (const c of s.cells) {
        if (c.thresholdDb !== null) rels.push(relativeThresholdDb(c.thresholdDb, cal))
        else if (c.boundDb !== null) rels.push(relativeThresholdDb(c.boundDb, cal))
      }
    const dataMax = rels.length ? Math.max(...rels) : 0
    const dataMin = rels.length ? Math.min(...rels) : -100
    const hi = Math.max(0, Math.ceil((dataMax + 2) / 20) * 20)
    const lo = Math.min(-100, Math.floor((dataMin - 2) / 20) * 20)
    const ticks: number[] = []
    for (let t = hi; t >= lo; t -= 20) ticks.push(t)
    return { yMax: hi, yMin: lo, yTicks: ticks }
  }, [series, cal])

  const xScale = (hz: number) =>
    M.left + ((Math.log10(hz) - Math.log10(minHz)) / (Math.log10(maxHz) - Math.log10(minHz))) * PLOT_W
  const yScale = (db: number) => {
    const y = M.top + ((yMax - db) / (yMax - yMin)) * PLOT_H
    return Math.min(M.top + PLOT_H, Math.max(M.top, y))
  }

  function relPoint(c: CellResult): number | null {
    if (c.thresholdDb === null) return null
    return relativeThresholdDb(c.thresholdDb, cal)
  }

  function boundRel(c: CellResult): number {
    return relativeThresholdDb(c.boundDb ?? cal.referenceCeilingDbFS, cal)
  }

  return (
    <svg
      ref={svgRef}
      viewBox={`0 0 ${W} ${H}`}
      width="100%"
      role="img"
      aria-label="Relative threshold curve"
      style={{ background: '#10141b', borderRadius: 8 }}
    >
      {/* Low-confidence / untestable shading */}
      <rect
        x={xScale(minHz)}
        y={M.top}
        width={Math.max(0, xScale(20) - xScale(minHz))}
        height={PLOT_H}
        fill="#ffcc6611"
      />
      <rect
        x={xScale(Math.min(LOW_CONF_ABOVE, maxHz))}
        y={M.top}
        width={Math.max(0, xScale(maxHz) - xScale(Math.min(LOW_CONF_ABOVE, maxHz)))}
        height={PLOT_H}
        fill="#ffcc6611"
      />
      {effectiveTopHz < requestedTopHz && (
        <rect
          x={xScale(effectiveTopHz)}
          y={M.top}
          width={Math.max(0, xScale(maxHz) - xScale(effectiveTopHz))}
          height={PLOT_H}
          fill="#ff6b6b22"
        />
      )}

      {/* Grid + axes */}
      {X_TICKS.filter((t) => t >= minHz && t <= maxHz).map((t) => (
        <g key={`x${t}`}>
          <line x1={xScale(t)} y1={M.top} x2={xScale(t)} y2={M.top + PLOT_H} stroke="#2a313d" />
          <text x={xScale(t)} y={H - 24} fill="#9aa4b2" fontSize="11" textAnchor="middle">
            {t >= 1000 ? `${t / 1000}k` : t}
          </text>
        </g>
      ))}
      {yTicks.map((t) => (
        <g key={`y${t}`}>
          <line x1={M.left} y1={yScale(t)} x2={M.left + PLOT_W} y2={yScale(t)} stroke="#2a313d" />
          <text x={M.left - 8} y={yScale(t) + 4} fill="#9aa4b2" fontSize="11" textAnchor="end">
            {t}
          </text>
        </g>
      ))}
      <text x={M.left + PLOT_W / 2} y={H - 6} fill="#9aa4b2" fontSize="12" textAnchor="middle">
        Frequency (Hz, log)
      </text>
      <text
        x={-(M.top + PLOT_H / 2)}
        y={14}
        fill="#9aa4b2"
        fontSize="12"
        textAnchor="middle"
        transform="rotate(-90)"
      >
        Relative threshold (dB · lower = more sensitive)
      </text>

      {series.map((s) => {
        const pts = s.cells
          .filter((c) => relPoint(c) !== null)
          .sort((a, b) => a.freq - b.freq)
        const line = pts
          .map((c, i) => `${i === 0 ? 'M' : 'L'} ${xScale(c.freq)} ${yScale(relPoint(c)!)}`)
          .join(' ')

        const bandTop = pts
          .map((c, i) => `${i === 0 ? 'M' : 'L'} ${xScale(c.freq)} ${yScale(relPoint(c)! + (c.sd ?? 0))}`)
          .join(' ')
        const bandBottom = pts
          .slice()
          .reverse()
          .map((c) => `L ${xScale(c.freq)} ${yScale(relPoint(c)! - (c.sd ?? 0))}`)
          .join(' ')

        return (
          <g key={s.label}>
            {pts.length > 1 && (
              <path d={`${bandTop} ${bandBottom} Z`} fill={s.color} opacity={0.12} />
            )}
            <path d={line} fill="none" stroke={s.color} strokeWidth={2} />
            {pts.map((c) => (
              <circle key={`${s.label}-${c.freq}`} cx={xScale(c.freq)} cy={yScale(relPoint(c)!)} r={2.5} fill={s.color} />
            ))}
            {/* Censored markers: up-arrow (≥ceiling, insensitive) / down-arrow (≤floor). */}
            {s.cells
              .filter((c) => c.censored !== 'none')
              .map((c) => {
                const y = yScale(boundRel(c))
                const x = xScale(c.freq)
                const up = c.censored === 'right'
                const tip = up ? y - 7 : y + 7
                return (
                  <path
                    key={`${s.label}-cens-${c.freq}`}
                    d={`M ${x - 4} ${y} L ${x + 4} ${y} L ${x} ${tip} Z`}
                    fill={s.color}
                    opacity={0.8}
                  />
                )
              })}
          </g>
        )
      })}
    </svg>
  )
}
