/**
 * AgentRecorder — worker-side watch-scoped, cycle-stamped recorder (§11 R2).
 *
 * Lives in the sim worker. Pre-v2 taps runner onStateUpdate + serial paths
 * directly; post-v2 (§10 rings) it can re-point at the SAB telemetry ring
 * without changing the schema. Schema (stable, versioned):
 *   { seq, cycles, simTimeMs, kind, PinChange{boardId,pin,state} |
 *     SerialOutput{boardId,data,source} | ComponentState{id,key,value} |
 *     RunEvent{code,message?} }
 *
 * Rules: watch-scoped (unwatched = zero cost), sim-time stamped, lossy ring
 * (overwrite-oldest, dropped counter), capped per event kind (below).
 * getTrace pages by seq; snapshot stays a full-fidelity postMessage path
 * owned by the caller (grading), never this ring.
 *
 * Retention policy (per-kind sub-rings, merged by seq on read): a single
 * shared 500-event ring let PinChange floods (fast bit-bang sketches emit
 * thousands of pin events) evict early SerialOutput (e.g. the READY banner
 * every assert keys on). Kind quotas guarantee SerialOutput is never
 * evicted by other kinds. Worst-case retained memory is bounded by the
 * quota sum (~1.7k small events ≈ well under 1 MB in the worker).
 */
export const AGENT_TRACE_CAP = 500;

/** Bare numeric identity for pin labels: GPIO13/GP13/D13/13 → '13'. */
export function normPinId(p) {
  const s = String(p ?? '').toUpperCase();
  const m = s.match(/^(?:GPIO|GP|D)?(\d+)$/);
  return m ? m[1] : s;
}

export class AgentRecorder {
  constructor(cap = AGENT_TRACE_CAP) {
    this.cap = Math.max(16, Number(cap) || AGENT_TRACE_CAP);
    const c = this.cap;
    this.quotas = {
      // Serial is per-byte: a chatty sketch (or ESP32 ROM boot banner +
      // a few KB of prints) exceeds 2*cap on its own. 8*cap (~4000 small
      // events worst case) keeps early lines (READY) retainable for a
      // whole run while remaining strictly bounded.
      SerialOutput: c * 8,
      PinChange: Math.max(16, Math.ceil(c / 2)),
      ComponentState: Math.max(16, Math.ceil(c / 2)),
      RunEvent: 64,
    };
    this.defaultQuota = Math.max(16, Math.ceil(c / 2));
    this.queues = { SerialOutput: [], PinChange: [], ComponentState: [], RunEvent: [] };
    this.events = [];
    this.seq = 0;
    this.dropped = 0;
    this.watch = { pins: [], serial: false, components: [] };
    this.active = false;
    this.cycles = 0;
    this.simTimeMs = 0;
  }

  startCapture(watch) {
    this.watch = {
      pins: Array.isArray(watch?.pins) ? watch.pins.map(String) : [],
      serial: watch?.serial === true,
      components: Array.isArray(watch?.components)
        ? watch.components.map((c) => ({ id: String(c?.id || ''), keys: Array.isArray(c?.keys) ? c.keys.map(String) : [] }))
        : [],
    };
    this.queues = { SerialOutput: [], PinChange: [], ComponentState: [], RunEvent: [] };
    this.events = [];
    this.seq = 0;
    this.dropped = 0;
    this.active = true;
  }

  stopCapture() {
    this.active = false;
  }

  push(kind, payload, cycles, simTimeMs) {
    if (!this.active) return;
    if (cycles !== undefined) this.cycles = Number(cycles) || this.cycles;
    if (simTimeMs !== undefined) this.simTimeMs = Number(simTimeMs) || this.simTimeMs;
    const evt = {
      seq: this.seq++,
      cycles: this.cycles,
      simTimeMs: this.simTimeMs,
      kind,
      ...payload,
    };
    const q = this.queues[kind] || (this.queues[kind] = []);
    const quota = this.quotas[kind] ?? this.defaultQuota;
    if (q.length >= quota) {
      q.shift();
      this.dropped += 1;
    }
    q.push(evt);
  }

  pushPinChange(boardId, pin, state, cycles, simTimeMs) {
    if (!this.active) return;
    // Watch lists use canvas pin ids ('13'); runner taps may report engine
    // forms ('GPIO13', 'GP13', 'D13'). Match on the bare numeric identity
    // so GPIOxx-labelled taps are not silently filtered out (ESP32/Pico
    // sense pins saw zero PinChange events before this).
    if (this.watch.pins.length > 0 && !this.watch.pins.some((w) => normPinId(w) === normPinId(pin))) return;
    this.push('PinChange', { boardId: String(boardId || 'default'), pin: String(pin), state: !!state }, cycles, simTimeMs);
  }

  pushSerial(boardId, data, source, cycles, simTimeMs) {
    if (!this.active || !this.watch.serial) return;
    this.push('SerialOutput', { boardId: String(boardId || 'default'), data: String(data ?? ''), source: String(source || 'uart') }, cycles, simTimeMs);
  }

  pushComponentState(id, key, value, cycles, simTimeMs) {
    if (!this.active) return;
    const rule = this.watch.components.find((c) => c.id === String(id));
    if (!rule) return;
    if (rule.keys.length > 0 && !rule.keys.includes(String(key))) return;
    let v = value;
    try {
      if (typeof v === 'object') v = JSON.parse(JSON.stringify(v));
    } catch { /* keep raw */ }
    this.push('ComponentState', { id: String(id), key: String(key), value: v }, cycles, simTimeMs);
  }

  pushRunEvent(code, message, cycles, simTimeMs) {
    if (!this.active) return;
    this.push('RunEvent', { code: String(code), message: message ? String(message) : undefined }, cycles, simTimeMs);
  }

  getTrace(sinceSeq = 0, limit = 500) {
    const since = Math.max(0, Number(sinceSeq) || 0);
    const n = Math.max(1, Math.min(2000, Number(limit) || 500));
    const merged = [];
    for (const k of Object.keys(this.queues)) {
      for (const e of this.queues[k]) if (e.seq >= since) merged.push(e);
    }
    merged.sort((a, b) => a.seq - b.seq);
    const events = merged.slice(0, n);
    this.events = events;
    return {
      events,
      dropped: this.dropped,
      simTimeMs: this.simTimeMs,
      cycles: this.cycles,
      nextSeq: this.seq,
    };
  }
}

/**
 * Local assert evaluator (runs in the bridge, not in the LLM).
 * assertions: [{ id, when:{pin,state}?, expect:{PinChange|SerialOutput|
 *   ComponentState|RunEvent}, withinMs }]
 * Returns [{ id, pass, actual, atSimTimeMs, detail }].
 */
export function evaluateAssertions(assertions, trace, pinFallback) {
  const events = Array.isArray(trace?.events) ? trace.events : [];
  const out = [];
  for (const a of assertions || []) {
    const id = String(a?.id || 'assert');
    const withinMs = Number(a?.withinMs ?? 5000);
    const expect = a?.expect || {};
    const when = a?.when || null;
    // Gate: optional `when` pin precondition — find its sim-time first.
    let t0 = 0;
    if (when && when.pin !== undefined) {
      const hit = events.find(
        (e) => e.kind === 'PinChange' && normPinId(e.pin) === normPinId(when.pin)
          && (when.state === undefined || !!e.state === !!when.state),
      );
      if (!hit) {
        out.push({ id, pass: false, actual: null, atSimTimeMs: null, detail: `precondition pin ${when.pin} not observed` });
        continue;
      }
      t0 = Number(hit.simTimeMs) || 0;
    }
    const match = findExpectation(expect, events, t0, withinMs, pinFallback);
    out.push({ id, ...match });
  }
  return out;
}

function lookupPinFallback(pinFallback, want) {
  if (!pinFallback || typeof pinFallback !== 'object' || want.pin === undefined) return undefined;
  const pin = String(want.pin);
  const forms = [pin, normPinId(pin), `GPIO${normPinId(pin)}`, `GP${normPinId(pin)}`, `D${normPinId(pin)}`];
  const inMap = (m) => { for (const f of forms) if (f in m) return m[f]; return undefined; };
  if (want.boardId !== undefined && pinFallback[want.boardId]) {
    const m = pinFallback[want.boardId];
    if (m && typeof m === 'object') { const v = inMap(m); if (v !== undefined) return v; }
  }
  // flat map { pin: value }
  const flat = inMap(pinFallback);
  if (flat !== undefined && (typeof flat !== 'object' || flat === null)) return flat;
  // any-board search
  for (const bid of Object.keys(pinFallback)) {
    const m = pinFallback[bid];
    if (m && typeof m === 'object') { const v = inMap(m); if (v !== undefined) return v; }
  }
  return undefined;
}

function findExpectation(expect, events, t0, withinMs, pinFallback) {
  // SerialOutput { contains } — match against the accumulated serial stream
  // in the window (worker taps are per-byte, so a multi-char needle spans
  // events). Single-event matches are a subset of the joined stream.
  if (expect.SerialOutput) {
    const needle = String(expect.SerialOutput.contains ?? expect.SerialOutput.data ?? '');
    const inWindow = events.filter(
      (e) => e.kind === 'SerialOutput'
        && (Number(e.simTimeMs) || 0) >= t0
        && (Number(e.simTimeMs) || 0) <= t0 + withinMs,
    );
    const joined = inWindow.map((e) => String(e.data || '')).join('');
    const idx = joined.indexOf(needle);
    if (idx >= 0) {
      const hit = inWindow.find((e) => String(e.data || '').includes(needle)) || inWindow[0];
      return {
        pass: true,
        actual: joined.slice(Math.max(0, idx - 20), idx + needle.length + 20),
        atSimTimeMs: hit ? hit.simTimeMs : null,
        detail: `serial contains '${needle}'`,
      };
    }
    return { pass: false, actual: null, atSimTimeMs: null, detail: `serial missing '${needle}' within ${withinMs}ms` };
  }
  // ComponentState { id, key, value }
  if (expect.ComponentState) {
    const want = expect.ComponentState;
    const hit = events.find(
      (e) => e.kind === 'ComponentState'
        && String(e.id) === String(want.id ?? '')
        && (want.key === undefined || String(e.key) === String(want.key))
        && (want.value === undefined || e.value === want.value)
        && (Number(e.simTimeMs) || 0) >= t0
        && (Number(e.simTimeMs) || 0) <= t0 + withinMs,
    );
    if (hit) return { pass: true, actual: { [hit.key]: hit.value }, atSimTimeMs: hit.simTimeMs, detail: `${hit.id}.${hit.key} matched` };
    return { pass: false, actual: null, atSimTimeMs: null, detail: `ComponentState ${want.id}.${want.key ?? '*'} not observed within ${withinMs}ms` };
  }
  // PinChange { pin/boardId, state }
  if (expect.PinChange) {
    const want = expect.PinChange;
    const hit = events.find(
      (e) => e.kind === 'PinChange'
        && (want.pin === undefined || normPinId(e.pin) === normPinId(want.pin))
        && (want.state === undefined || !!e.state === !!want.state)
        && (Number(e.simTimeMs) || 0) >= t0
        && (Number(e.simTimeMs) || 0) <= t0 + withinMs,
    );
    if (hit) return { pass: true, actual: { pin: hit.pin, state: hit.state }, atSimTimeMs: hit.simTimeMs, detail: `pin ${hit.pin}=${hit.state}` };
    // Fallback: pins that never change (constant-HIGH), analog-valued pins, and
    // sense/input pins may legitimately produce no PinChange event. Evaluate
    // the expectation against the snapshot pin state instead (boolean state,
    // or voltage with digital-high = >= 2.0V). A genuinely wrong level still
    // fails here — the fallback only supplies the missing observation.
    const fb = lookupPinFallback(pinFallback, want);
    if (fb !== undefined && fb !== null) {
      const fbHigh = typeof fb === 'number' ? fb >= 2.0 : !!fb;
      const atMs = events.length ? (Number(events[events.length - 1].simTimeMs) || null) : null;
      if (want.state === undefined || fbHigh === !!want.state) {
        return { pass: true, actual: { pin: String(want.pin ?? '*'), state: fbHigh, fallback: fb }, atSimTimeMs: atMs, detail: `pin ${want.pin}=${fbHigh} (snapshot fallback, no PinChange event)` };
      }
      return { pass: false, actual: { pin: String(want.pin ?? '*'), state: fbHigh, fallback: fb }, atSimTimeMs: atMs, detail: `PinChange ${want.pin} expected ${!!want.state}, snapshot pin state is ${fbHigh}` };
    }
    return { pass: false, actual: null, atSimTimeMs: null, detail: `PinChange ${want.pin ?? '*'} not observed within ${withinMs}ms` };
  }
  // RunEvent { code }
  if (expect.RunEvent) {
    const want = expect.RunEvent;
    const hit = events.find(
      (e) => e.kind === 'RunEvent'
        && (want.code === undefined || String(e.code) === String(want.code))
        && (Number(e.simTimeMs) || 0) >= t0
        && (Number(e.simTimeMs) || 0) <= t0 + withinMs,
    );
    if (hit) return { pass: true, actual: { code: hit.code }, atSimTimeMs: hit.simTimeMs, detail: `run event ${hit.code}` };
    return { pass: false, actual: null, atSimTimeMs: null, detail: `RunEvent ${want.code ?? '*'} not observed within ${withinMs}ms` };
  }
  return { pass: false, actual: null, atSimTimeMs: null, detail: 'empty expectation' };
}
