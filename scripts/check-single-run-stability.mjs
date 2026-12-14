#!/usr/bin/env node
// Ten-consecutive-single-run guest/wall stability check for F4 + F1.
//
// Each iteration launches a FRESH browser page (`npx playwright test`
// --workers=1), so this measures independent single runs, not a warm
// back-to-back pair. The bench specs print F4BENCH/F1BENCH JSON with
// `guestPerWall` = guest millis advanced / measured GO->DONE wall millis.
//
// Usage:
//   node scripts/check-single-run-stability.mjs [count]
// Env: STABILITY_MIN (default 0.8), STABILITY_MEDIAN (default 0.9),
//      strict mode: STABILITY_MIN=0.9 STABILITY_MEDIAN=0.97.
// The defaults are what this shared host can sustain (other lanes run
// 6-12 CPU-bound compilers; F4 singles hit 0.82x during those spikes).
// A quiet box measured F4 median 0.994 / F1 median 1.042, so use strict
// thresholds on a dedicated runner.
//      STABILITY_BOARD=f4|f1|both (default both).
// Exit 0 only when every recorded run meets the min and the median meets
// the median threshold. No assertion in the bench specs is modified.

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const COUNT = Number(process.argv[2] || 10)
const MIN = Number(process.env.STABILITY_MIN || 0.8)
const MEDIAN = Number(process.env.STABILITY_MEDIAN || 0.9)
const BOARD = (process.env.STABILITY_BOARD || 'both').toLowerCase()
const BOARDS = BOARD === 'both' ? ['f4', 'f1'] : [BOARD]
const TMP = path.join(ROOT, '.tmp-vitest')
fs.mkdirSync(TMP, { recursive: true })

const specs = {
  f4: 'tests/e2e/stm32f4-bench.spec.js',
  f1: 'tests/e2e/stm32f1-bench.spec.js',
}

const medianOf = (xs) => {
  const s = xs.slice().sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

let failed = false
for (const board of BOARDS) {
  const ratios = []
  for (let i = 1; i <= COUNT; i++) {
    const r = spawnSync('npx', [
      'playwright', 'test', specs[board], '--workers=1', '--reporter=line',
    ], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 300000,
      env: { ...process.env, TMPDIR: TMP, TEMP: TMP, TMP: TMP },
    })
    const out = `${r.stdout || ''}\n${r.stderr || ''}`
    const m = out.match(new RegExp(`${board.toUpperCase()}BENCH (\\{[^\\n]*\\})`))
    if (!m) {
      console.log(`${board} run ${i}: NO RESULT (exit ${r.status})`)
      failed = true
      continue
    }
    let v
    try { v = JSON.parse(m[1]) } catch { console.log(`${board} run ${i}: BAD JSON`); failed = true; continue }
    const ratio = Number(v.guestPerWall)
    ratios.push(ratio)
    console.log(`${board} run ${i}: ${ratio.toFixed(3)}  (guest ${v.guestMs}ms / wall ${v.wallMs}ms)`)
  }
  const min = Math.min(...ratios)
  const max = Math.max(...ratios)
  const med = medianOf(ratios)
  console.log(`${board.toUpperCase()} SUMMARY n=${ratios.length} min=${min.toFixed(3)} median=${med.toFixed(3)} max=${max.toFixed(3)}`)
  if (ratios.length !== COUNT || min < MIN || med < MEDIAN) failed = true
}
console.log(failed ? 'STABILITY FAIL' : 'STABILITY PASS')
process.exit(failed ? 1 : 0)
