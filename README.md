# Audiometer

A browser tool that maps your **relative hearing sensitivity** from 10 Hz to 25 kHz using pure
sine tones and repeated blind threshold tests. Implements the design in
[`aidocs/001_hearing_test_plan.md`](aidocs/001_hearing_test_plan.md).

> Not a medical or diagnostic device. It measures your whole playback chain (DAC + transducer +
> ears), not your ears in isolation, and has no access to true sound pressure — results are a
> *relative* sensitivity map. Use wired headphones in a quiet room.

## Run

```bash
bun install
bun run dev      # http://localhost:5173
bun run build    # typecheck + production build into dist/
```

## Flow

1. **Intro / environment** — disclaimer, checklist, sample-rate detection (requests 96 kHz; caps
   the top frequency if the hardware can't reach it), setup note, resolution.
2. **Calibration** — set a comfortable 1 kHz reference, confirm the sensitive-band ceiling
   (ISO 226 attenuation applied), reaction-time probe.
3. **Phase B — binaural scan** — every frequency, both ears, shuffled & blind. Press `Space` when
   you hear a tone.
4. **Phase C — monaural scan** — every frequency on each ear, shuffled & blind.
5. **Results** — relative threshold curve (binaural / left / right) with confidence bands and
   censored markers; interaural asymmetry; export JSON/CSV/PNG.
6. **History** — overlay and compare past sessions (warns across different hardware/setup).

## Architecture (`src/`)

- `audio/` — `context` (AudioContext + sample-rate cap), `tone` (anti-click sine + merger-based
  L/R routing), `level` (dBFS↔gain), `iso226` (Formula 1 + Table 1, attenuation-only EQ curve).
- `engine/` — `frequencies` (deterministic log-spaced generator), `prng` (seedable),
  `calibration` (ceiling/floor), `threshold` (single ascending run), `stats` (censored-aware
  aggregation), `scan` (materialized queue, adaptive bracketing, catch trials).
- `storage/` — versioned `localStorage` schema, quota/private-mode failure path, CSV/PNG export.
- `ui/` — wizard steps, results chart, history, tone playground.

## ISO 226 data

The equal-loudness coefficients are from ISO 226:2023 (kept locally, not committed). Used for the
EQ *shape* only at a nominal phon level — never as absolute SPL. See plan §4 / §11.
