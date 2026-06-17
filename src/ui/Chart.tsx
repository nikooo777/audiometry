import { useMemo, useState } from 'react'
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
/** Height of the plot box (axes live here); the legend band is added below. */
const H = 460
const M = { top: 20, right: 20, bottom: 44, left: 56 }
const PLOT_W = W - M.left - M.right
const PLOT_H = H - M.top - M.bottom

/** Above the ISO 226 range (and below 20 Hz) the EQ curve is extrapolated and
 *  transducers are unreliable — shaded as low-confidence. Matches frequencies.ts. */
const LOW_CONF_ABOVE = 12500

const X_TICKS = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]

/** Approximate width of one character at fontSize 11, for sizing text boxes. */
const CHAR_W = 6.2

const LEGEND_ROW_H = 20
const LEGEND_PAD_TOP = 16
const LEGEND_SWATCH = 22
const LEGEND_GAP = 24

const fmtDb = (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}`

interface LegendEntry {
  label: string
  color: string
  w: number
}

interface TipLine {
  color: string | null
  text: string
}

interface Hover {
  freq: number
  x: number
  y: number
}

export function ResultsChart({ cal, series, effectiveTopHz, requestedTopHz, svgRef }: ChartProps) {
  const [hover, setHover] = useState<Hover | null>(null)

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

  /** Plotted y for a cell (threshold, or its censored bound), else null. */
  function plottedY(c: CellResult): number | null {
    const rel = relPoint(c)
    if (rel !== null) return yScale(rel)
    if (c.censored !== 'none') return yScale(boundRel(c))
    return null
  }

  // Hit-targets: one per plotted point, keyed to its frequency so hovering any
  // point reveals every series' value at that frequency.
  const hitPoints: Hover[] = []
  for (const s of series)
    for (const c of s.cells) {
      const y = plottedY(c)
      if (y !== null) hitPoints.push({ freq: c.freq, x: xScale(c.freq), y })
    }

  // Legend band below the plot — never overlaps data and survives PNG export.
  const legendEntries: LegendEntry[] = series.map((s) => ({
    label: s.label,
    color: s.color,
    w: LEGEND_SWATCH + 6 + Math.min(240, s.label.length * CHAR_W) + LEGEND_GAP,
  }))
  const maxRowW = W - 32
  const legendRows: LegendEntry[][] = []
  {
    let cur: LegendEntry[] = []
    let curW = 0
    for (const e of legendEntries) {
      if (cur.length && curW + e.w > maxRowW) {
        legendRows.push(cur)
        cur = []
        curW = 0
      }
      cur.push(e)
      curW += e.w
    }
    if (cur.length) legendRows.push(cur)
  }
  const legendBandH = legendRows.length ? legendRows.length * LEGEND_ROW_H + LEGEND_PAD_TOP + 6 : 0
  const TOTAL_H = H + legendBandH

  function pointsAtFreq(freq: number) {
    const out: { color: string; x: number; y: number }[] = []
    for (const s of series) {
      const c = s.cells.find((cc) => cc.freq === freq)
      if (!c) continue
      const y = plottedY(c)
      if (y !== null) out.push({ color: s.color, x: xScale(freq), y })
    }
    return out
  }

  function buildTooltip(h: Hover) {
    const lines: TipLine[] = [{ color: null, text: `${h.freq} Hz` }]
    let lowConf = false
    for (const s of series) {
      const c = s.cells.find((cc) => cc.freq === h.freq)
      if (!c) continue
      if (c.lowConfidence) lowConf = true
      if (c.thresholdDb !== null) {
        const sd = c.sd !== null ? ` (±${c.sd.toFixed(1)})` : ''
        lines.push({ color: s.color, text: `${s.label}  ${fmtDb(relativeThresholdDb(c.thresholdDb, cal))} dB${sd}` })
      } else if (c.censored === 'right') {
        lines.push({ color: s.color, text: `${s.label}  ≥ ${fmtDb(boundRel(c))} dB (not heard)` })
      } else if (c.censored === 'left') {
        lines.push({ color: s.color, text: `${s.label}  ≤ ${fmtDb(boundRel(c))} dB (heard at floor)` })
      }
    }
    if (lowConf) lines.push({ color: null, text: '⚠ low-confidence band' })

    const lineH = 15
    const widths = lines.map((l) => (l.color ? 22 : 8) + l.text.length * CHAR_W)
    const boxW = Math.max(150, ...widths) + 10
    const boxH = lines.length * lineH + 12
    let bx = h.x + 12
    let by = h.y - boxH - 12
    if (bx + boxW > M.left + PLOT_W) bx = h.x - 12 - boxW
    if (bx < M.left) bx = M.left + 2
    if (by < M.top) by = h.y + 12
    if (by + boxH > M.top + PLOT_H) by = M.top + PLOT_H - boxH
    // Guard the degenerate case (boxH > PLOT_H, e.g. a huge compare selection):
    // keep the top edge on-canvas rather than letting it float off the plot.
    if (by < M.top) by = M.top + 2
    return { lines, bx, by, boxW, boxH, lineH }
  }

  const tip = hover ? buildTooltip(hover) : null

  return (
    <svg
      ref={svgRef}
      viewBox={`0 0 ${W} ${TOTAL_H}`}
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

      {series.map((s, si) => {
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
          <g key={`series-${si}`}>
            {pts.length > 1 && (
              <path d={`${bandTop} ${bandBottom} Z`} fill={s.color} opacity={0.12} />
            )}
            <path d={line} fill="none" stroke={s.color} strokeWidth={2} />
            {pts.map((c) => (
              <circle key={`pt-${si}-${c.freq}`} cx={xScale(c.freq)} cy={yScale(relPoint(c)!)} r={2.5} fill={s.color} />
            ))}
            {/* Censored markers: up-arrow (≥ceiling, insensitive) / down-arrow (≤floor). */}
            {s.cells
              .filter((c) => c.censored !== 'none')
              .map((c) => {
                const y = yScale(boundRel(c))
                const x = xScale(c.freq)
                const up = c.censored === 'right'
                const tipY = up ? y - 7 : y + 7
                return (
                  <path
                    key={`cens-${si}-${c.freq}`}
                    d={`M ${x - 4} ${y} L ${x + 4} ${y} L ${x} ${tipY} Z`}
                    fill={s.color}
                    opacity={0.8}
                  />
                )
              })}
          </g>
        )
      })}

      {/* Legend in its own band below the plot (captured by PNG export) */}
      {legendRows.flatMap((row, ri) => {
        const rowW = row.reduce((a, e) => a + e.w, 0) - LEGEND_GAP
        let x = (W - rowW) / 2
        const y = H + LEGEND_PAD_TOP + ri * LEGEND_ROW_H
        return row.map((e, ci) => {
          const sx = x
          x += e.w
          return (
            <g key={`leg-${ri}-${ci}`}>
              <line x1={sx} y1={y} x2={sx + LEGEND_SWATCH} y2={y} stroke={e.color} strokeWidth={2} />
              <circle cx={sx + LEGEND_SWATCH / 2} cy={y} r={2.5} fill={e.color} />
              <text x={sx + LEGEND_SWATCH + 6} y={y + 4} fill="#cdd6e4" fontSize="11">
                {e.label}
              </text>
            </g>
          )
        })
      })}

      {/* Hover: vertical guide + rings on every series' point at the frequency */}
      {hover && (
        <line x1={hover.x} y1={M.top} x2={hover.x} y2={M.top + PLOT_H} stroke="#ffffff22" strokeDasharray="3 3" pointerEvents="none" />
      )}
      {hover &&
        pointsAtFreq(hover.freq).map((p, i) => (
          <circle key={`hl-${i}`} cx={p.x} cy={p.y} r={5} fill="none" stroke={p.color} strokeWidth={1.5} pointerEvents="none" />
        ))}

      {/* Transparent hover hit-targets, on top of the interactive layers */}
      {hitPoints.map((p, i) => (
        <circle
          key={`hit-${i}`}
          cx={p.x}
          cy={p.y}
          r={10}
          fill="transparent"
          style={{ cursor: 'pointer' }}
          onMouseEnter={() => setHover(p)}
          onMouseLeave={() => setHover(null)}
        />
      ))}

      {tip && (
        <g pointerEvents="none">
          <rect x={tip.bx} y={tip.by} width={tip.boxW} height={tip.boxH} rx={6} fill="#0d1016" opacity={0.96} stroke="#3a4453" />
          {tip.lines.map((ln, i) => {
            const baseline = tip.by + 16 + i * tip.lineH
            return (
              <g key={i}>
                {ln.color && <circle cx={tip.bx + 12} cy={baseline - 4} r={3} fill={ln.color} />}
                <text
                  x={tip.bx + (ln.color ? 22 : 8)}
                  y={baseline}
                  fill={ln.color ? '#e6ecf5' : '#9aa4b2'}
                  fontSize="11"
                  fontWeight={i === 0 ? 600 : 400}
                >
                  {ln.text}
                </text>
              </g>
            )
          })}
        </g>
      )}
    </svg>
  )
}
