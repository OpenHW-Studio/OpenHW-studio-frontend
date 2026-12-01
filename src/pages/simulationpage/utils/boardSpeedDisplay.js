/**
 * Speed-panel display contract (ui-owned, no engine changes).
 *
 * Two engines publish guest pace into `window.__simPaceByBoard`:
 *
 *   - `pyodide` (pi3 / rp4a / pi5): a CPython script advances an in-process
 *     virtual millisecond clock. Its guest/wall ratio is a MODEL PARAMETER,
 *     not a real-time speed: a script can advance minutes of virtual time in
 *     milliseconds of wall time. Tag these rows `virtual` and explain it.
 *   - `sbc-emu` (rp4b): a real AArch64 guest clock paced against wall time,
 *     fast-forwarded while the guest is idle. MIPS, when published by the
 *     runner, is a real instruction counter. Tag these rows `real guest`.
 *
 * All numbers come from telemetry already emitted by the runners. A row with
 * no valid EMA is never fabricated: the panel falls back to the requested
 * speed setting instead.
 */

const PI_FAMILIES = new Map([
  ['pi3', { family: 'pi3', engine: 'pyodide', engineTag: 'virtual' }],
  ['rp4a', { family: 'rp4a', engine: 'pyodide', engineTag: 'virtual' }],
  ['rp4b', { family: 'rp4b', engine: 'sbc-emu', engineTag: 'real guest' }],
  ['pi5', { family: 'pi5', engine: 'pyodide', engineTag: 'virtual' }],
]);

/** Map a board component type to its Pi identity, or null for other boards. */
export function piBoardIdentity(type) {
  const s = String(type || '').toLowerCase();
  let family = null;
  if (/raspberry-pi-4-linux|(?:^|[-_/])rp4b(?:$|[-_/])/.test(s)) family = 'rp4b';
  else if (/(?:^|[-_/])pi3(?:$|[-_/])|raspberry-pi-3/.test(s)) family = 'pi3';
  else if (/(?:^|[-_/])rp4a(?:$|[-_/])|(?:^|[-_/])pi4(?:$|[-_/])|raspberry-pi-4/.test(s)) family = 'rp4a';
  else if (/(?:^|[-_/])pi5(?:$|[-_/])|raspberry-pi-5/.test(s)) family = 'pi5';
  return family ? { ...PI_FAMILIES.get(family), family } : null;
}

/**
 * Engine tag for a board instance id. A per-instance unkernel selection is
 * visible in the component attrs (engine === 'unkernel'); without a component
 * list the id alone cannot tell which engine was selected, so the label never
 * guesses. Pass `components` from the live component state to get exact tags.
 */
export function engineTagForBoard(boardId, components, identity) {
  const comp = (Array.isArray(components) ? components : []).find(
    (c) => String(c?.id) === String(boardId),
  );
  if (comp && String(comp.attrs?.engine || '').toLowerCase() === 'unkernel') {
    return { engine: 'unkernel', engineTag: 'real guest', selector: true };
  }
  return {
    engine: identity.engine,
    engineTag: identity.engineTag,
    selector: !!comp,
  };
}

export const PACE_STALE_MS = 3000;
export const PACE_WINDOW_MS = 2000;

/**
 * Sustained guest/wall rate over a bounded window. Samples are the per-board
 * entries published by workerStateIngest.js, which already applies a slow EMA
 * to its `ema` field. The window is the whole workload when `verdict` supplies
 * its duration, otherwise 8 s.
 *
 * A least-squares fit on raw cumulative simMs counters was tried and rejected:
 * runners rebase those counters on stop/restart, producing nonsense. Taking
 * the MEDIAN of EMA samples was also rejected: a guest that finishes its
 * workload then idles lets the EMA decay through many near-zero samples, so
 * a successful run could display 16%. The 75th percentile is the sustained
 * pace while the guest was actually executing: single-frame dips (WFI
 * fast-forward, host GC, idle after a GPIO write) and boot spikes do not
 * move it.
 *
 * Returns null until at least three positive samples exist — never 0, never
 * NaN.
 */
export function windowRate(samples, now, verdictMs) {
  const horizon = Number.isFinite(verdictMs) && verdictMs > 0
    ? Math.min(30000, Number(verdictMs))
    : 8000;
  const start = now - horizon;
  // The runner rebases its cumulative guest clock after a stop/restart, so a
  // least-squares fit on raw (simMs, wallMs) counters can go negative and
  // produce nonsense. Use the median of the runner's own EMA samples inside
  // the run window instead: it is already rebasing-aware, and the median
  // rejects the single-frame bursts (WFI fast-forward, host GC, idle after a
  // GPIO write) that made the raw pill flash 1%.
  const rates = [];
  for (const s of samples) {
    const wall = Number(s?.wallMs);
    const rate = Number(s?.ema);
    if (!Number.isFinite(wall) || !Number.isFinite(rate) || wall <= start || wall > now || rate <= 0) continue;
    rates.push(rate);
  }
  // Do not call a single boot burst a measured rate: wait for a real sample
  // stream (~1 s of ticks) before replacing the explicit target label.
  if (rates.length < 3) return null;
  rates.sort((a, b) => a - b);
  const rate = rates[Math.min(rates.length - 1, Math.floor(rates.length * 0.75))];
  return Number.isFinite(rate) && rate >= 0 && rate <= 10 ? rate : null;
}

/**
 * Rolling per-board pace tracker. Fed by the same `verdict` the e2e harness
 * receives (duration/wallMs), so the fitted window follows the workload's
 * actual duration. A 3 s silence publishes a `stale` state: the last filtered
 * value stays visible but is labelled stale instead of silently flashing 1%.
 */
export class BoardPaceTracker {
  constructor() {
    this.rows = new Map();
  }

  /** Called on each 250 ms tick with the live pace store. */
  sample(store, now, speed, components, verdictMs) {
    for (const [bid, entry] of Object.entries(store || {})) {
      const id = String(bid);
      const seen = Number(entry?.at || entry?.wallMs);
      if (!Number.isFinite(seen)) continue;
      let row = this.rows.get(id);
      if (!row) {
        row = { samples: [], lastEma: null, lastAt: 0, lastSampled: 0, stale: false };
        this.rows.set(id, row);
      }
      if (seen > row.lastSampled) {
        row.lastSampled = seen;
        row.lastAt = now;
        const raw = Number(entry.ema);
        if (Number.isFinite(raw) && raw >= 0) row.lastEma = raw;
        row.samples.push({
          wallMs: Number(entry.wallMs), simMs: Number(entry.simMs), at: seen,
          ema: Number(entry.ema),
        });
        if (row.samples.length > 600) row.samples.splice(0, row.samples.length - 600);
      }
      row.stale = now - row.lastAt > PACE_STALE_MS;
    }
    return this.rows;
  }

  /** Mark all tracked boards stale immediately (e.g. after a refresh/reset). */
  reset() {
    for (const row of this.rows.values()) row.stale = true;
  }
}

const fmtPct = (v) => {
  if (!Number.isFinite(v)) return '';
  if (v < 0.1) return `<0.1%`;
  if (v < 10) return `${v.toFixed(1)}%`;
  return `${Math.round(v)}%`;
};

/**
 * Build the displayed rows: one line per board/engine, sorted by board id.
 * Returns `{ label, title, rows, stale }` or null when nothing publishable.
 */
export function buildSpeedDisplay(rows, store, now, speed, components, verdictMs) {
  const list = [];
  for (const [id, row] of rows) {
    const entry = store?.[id] || {};
    const idType = (Array.isArray(components) ? components : []).find(
      (c) => String(c?.id) === id,
    )?.type;
    const identity = piBoardIdentity(idType || entry?.type || entry?.engine || '');
    const ischemic = /unkernel/i.test(String(entry.engine || ''));
    const tag = identity && !ischemic
      ? engineTagForBoard(id, components, identity)
      : { engine: String(entry.engine || identity?.engine || 'model'), engineTag: ischemic ? 'real guest' : (identity?.engineTag || 'model'), selector: false };
    const pctFrom = (rate) => Math.max(0, Math.min(999, (rate / speed) * 100));
    const emaPct = Number(row.lastEma) > 0 ? pctFrom(Number(row.lastEma)) : null;
    const winRate = windowRate(row.samples, now, verdictMs);
    const winPct = winRate === null ? null : pctFrom(winRate);
    // Prefer the whole-workload window: an idle-after-work board keeps its
    // real rate instead of flashing a single 1% burst sample.
    const measured = winPct !== null ? winPct : (Number.isFinite(emaPct) ? emaPct : null);
    // An engine with no guest clock (unkernel) never publishes a rate. Show
    // the TARGET setting explicitly labelled as such — never a fabricated
    // measurement, never NaN. This is an engine/API gap, reported honestly.
    const noTelemetry = measured === null;
    const pct = noTelemetry ? Math.max(0, Math.min(999, speed * 100)) : measured;
    const guestMs = Number(entry.winGuestMs);
    const wallMs = Number(entry.winWallMs);
    const guestWall = Number.isFinite(guestMs) && Number.isFinite(wallMs) && wallMs > 0 && Math.max(0, now - wallMs) <= PACE_WINDOW_MS
      ? `guest ${Math.round(guestMs)}ms / wall ${Math.round(Math.max(1, now - wallMs))}ms`
      : null;
    const mips = Number(entry.mips);
    const mipsText = Number.isFinite(mips) && mips > 0 ? `${mips.toFixed(1)} MIPS` : null;
    const semantics = tag.engineTag === 'virtual'
      ? 'virtual script clock (not real-time; ratio is a model parameter)'
      : tag.engine === 'unkernel'
        ? 'real Linux guest; virtual clock advances in scripted steps'
        : 'real guest clock (fast-forwarded while idle); MIPS = instructions/s';
    const state = row.stale ? 'stale' : 'live';
    const detail = [
      `${id} (${tag.engineTag}, ${tag.engine}): ${fmtPct(pct)} ${noTelemetry ? 'TARGET ONLY (no guest-clock telemetry)' : 'guest/wall'} · ${state}`,
      guestWall,
      mipsText,
      noTelemetry
        ? 'no guest clock published by this engine (unkernel-runner.stepBudget() returns 0); target is NOT a measured speed'
        : semantics,
    ].filter(Boolean).join('\n  ');
    list.push({ id, tag, pct, state, noTelemetry, detail, mipsText, guestWall, lastLiveAt: row.lastAt });
  }
  if (!list.length) return null;
  list.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const anyStale = list.every((r) => r.state === 'stale');
  return {
    label: list.map((r) => `${r.id}: ${fmtPct(r.pct)} (${r.tag.engineTag}${r.noTelemetry ? ', target only' : ''})${r.state === 'stale' ? ' stale' : ''}`).join(', '),
    title: list.map((r) => r.detail).join('\n') + `\ntarget ${Math.round(speed * 100)}%\n` +
      'virtual = script-advanced virtual time, not real-time speed; ' +
      'real guest = board clock paced against wall, fast-forwarded while idle; ' +
      'stale = no telemetry for 3s after the run ended',
    rows: list,
    stale: anyStale,
    lastLiveAt: Math.max(...list.map((r) => r.lastLiveAt || 0)),
  };
}
