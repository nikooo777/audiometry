/**
 * Client-side export helpers (§8): JSON (via store.ts), CSV, and PNG of the
 * chart. All run in the browser on the user's own data.
 */

import type { Session } from './schema.ts'
import { relativeThresholdDb } from '../engine/calibration.ts'
import type { CellResult } from '../engine/types.ts'

export function sessionToCsv(session: Session): string {
  const header = [
    'phase', 'freq_hz', 'ear', 'relative_threshold_db', 'sd_db',
    'censored', 'bound_db', 'low_confidence', 'catch_trials', 'false_alarms',
  ].join(',')

  const rows: string[] = [header]
  const emit = (phase: string, cells: CellResult[]) => {
    for (const c of cells) {
      const rel = c.thresholdDb === null ? '' : relativeThresholdDb(c.thresholdDb, session.calibration).toFixed(2)
      const boundRel = c.boundDb === null ? '' : relativeThresholdDb(c.boundDb, session.calibration).toFixed(2)
      rows.push([
        phase, c.freq, c.ear, rel, c.sd?.toFixed(2) ?? '',
        c.censored, boundRel, c.lowConfidence ? '1' : '0', c.catchTrials, c.falseAlarms,
      ].join(','))
    }
  }
  emit('binaural', session.binaural)
  emit('monaural', session.monaural)
  return rows.join('\n')
}

export function downloadText(filename: string, text: string, mime: string): void {
  const blob = new Blob([text], { type: mime })
  const url = URL.createObjectURL(blob)
  triggerDownload(filename, url)
  URL.revokeObjectURL(url)
}

function triggerDownload(filename: string, url: string): void {
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
}

export async function downloadSvgAsPng(svg: SVGSVGElement, filename: string): Promise<void> {
  const xml = new XMLSerializer().serializeToString(svg)
  const svgBlob = new Blob([xml], { type: 'image/svg+xml;charset=utf-8' })
  const url = URL.createObjectURL(svgBlob)
  const img = new Image()
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve()
    img.onerror = () => reject(new Error('Failed to render chart image'))
    img.src = url
  })
  const scale = 2
  const canvas = document.createElement('canvas')
  canvas.width = (svg.viewBox.baseVal.width || svg.clientWidth) * scale
  canvas.height = (svg.viewBox.baseVal.height || svg.clientHeight) * scale
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#10141b'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
  URL.revokeObjectURL(url)
  canvas.toBlob((blob) => {
    if (!blob) return
    const pngUrl = URL.createObjectURL(blob)
    triggerDownload(filename, pngUrl)
    URL.revokeObjectURL(pngUrl)
  }, 'image/png')
}
