import { validateToolCall, AGENT_TOOLS_VERSION } from './tools.schema.ts';
import { AgentRecorder, evaluateAssertions } from './recorder.js';
import { useEditorStore } from '../pages/simulationpage/store/useEditorStore.js';
import { buildStarterProjectFiles, COMPONENTS_ROOT } from './componentTemplates.js';

export const AGENT_FILE_CAP_BYTES = 256 * 1024;
export const AGENT_MEMORY_CAP_BYTES = 32 * 1024;
const UNDO_DEPTH = 10;
const MEMORY_PATH = 'project/.agent/memory.md';
const MUTATING_TOOLS = new Set([
  'agent.place', 'agent.move', 'agent.delete', 'agent.setAttr', 'agent.wire',
  'agent.unwire', 'agent.writeFile', 'agent.patchFile', 'agent.deleteFile',
  'agent.createComponent', 'agent.memoryWrite',
  // applyComponent mutates the component registry (injects a type), so it
  // must snapshot like every other mutation — otherwise undoLast could
  // never unregister what it injected.
  'agent.applyComponent',
]);

/**
 * AgentBackend — executes every BROWSER_TOOLS entry against live state (R2).
 *
 * Constructed once per SimulatorPage mount with live refs; the bridge (WS)
 * and the in-browser panel (window.OpenHWAgent) both call into it.
 * Canvas tools mutate the canonical components[]/wires[] model consumed by
 * START and return model + runUnifiedValidation summary. Run tools talk to
 * the sim worker. Verify tools talk to the AgentRecorder.
 *
 * Nothing here imports ComponentEditorPage or TelemetryManager (§11.7).
 */
/**
 * Pending AGENT_TRACE waiters, keyed by reqId. SimulatorPage's worker
 * onmessage resolves them (see AGENT_TRACE note in the START postamble).
 */
const traceWaiters = new Map();
let traceReqSeq = 0;

export function resolveAgentTrace(msg) {
  try {
    const waiter = traceWaiters.get(msg?.reqId);
    if (!waiter) return false;
    traceWaiters.delete(msg.reqId);
    clearTimeout(waiter.timer);
    waiter.resolve(msg);
    return true;
  } catch {
    return false;
  }
}

function requestWorkerTrace(workerRef, { sinceSeq = 0, limit = 500, timeoutMs = 5000 } = {}) {
  const worker = workerRef?.current;
  // No worker yet (never ran, or stopped and torn down): empty trace, not an error.
  if (!worker) {
    return Promise.resolve({ ok: true, events: [], dropped: 0, simTimeMs: 0, cycles: 0, nextSeq: 0 });
  }
  const reqId = `tr-${Date.now()}-${(traceReqSeq += 1)}`;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      traceWaiters.delete(reqId);
      resolve({ ok: false, error: 'trace timeout: worker did not answer AGENT_GET_TRACE' });
    }, timeoutMs);
    traceWaiters.set(reqId, { resolve, timer });
    try {
      worker.postMessage({ type: 'AGENT_GET_TRACE', sinceSeq, limit, reqId });
    } catch (err) {
      traceWaiters.delete(reqId);
      clearTimeout(timer);
      resolve({ ok: false, error: String(err?.message || err) });
    }
  });
}

export function createAgentBackend(ctx) {
  const {
    componentsRef,
    wiresRef,
    setComponents,
    setWires,
    setCodeTab,
    runUnifiedValidation,
    ensureEmulatorRegistry,
    workerRef,
    isRunningRef,
    codeRef,
    recorder,
    // NEW (full-telemetry loop): same refs SimulatorPage already owns.
    handleRunRef,
    handleStopRef,
    serialHistoryRef,
    liveOopStatesRef,
    renderPinsByBoardRef,
    setSelectedTelemetryComponentIds,
    setComponentTelemetryEnabled,
    setTelemetryMode,
    setTelemetryWatchedParamsMap,
    // File tools (v1): live editor-store binding (SimulatorPage passes a
    // getter ref like handleRunRef; fallback = the zustand singleton).
    fileStoreRef,
    onComponentApplied,
  } = ctx;

  const rec = recorder || new AgentRecorder();

  // ── File store access + undo snapshots + call log (v1) ────────────────
  const fileStore = () => {
    try { return fileStoreRef?.current || useEditorStore.getState(); }
    catch { return useEditorStore.getState(); }
  };
  const cloneSafe = (v) => {
    try { return JSON.parse(JSON.stringify(v)); } catch { return null; }
  };
  const undoStack = [];
  const callLog = [];
  // Ids handed out by agent.place this session. Unioned into place's
  // used-set so back-to-back place calls (before componentsRef mirrors the
  // previous setComponents) can never allocate the same id twice — the
  // instance id must be unique in the project (type ≠ id).
  const allocatedPlaceIds = new Set();
  // ── Registry snapshot/restore (v1 fix: undo must revert injection) ──
  // A pre-mutation snapshot captures the dynamically-injected registry
  // surface: for every non-builtin COMPONENT_REGISTRY type, the live entry
  // object + pin-defs (+ raw source) BY REFERENCE (injection replaces these
  // objects wholesale, it does not mutate them, so refs stay valid), plus a
  // JSON clone of LOCAL_CATALOG (plain manifest data). Undo unregisters
  // exactly the dynamic types added since the snapshot, restores prior
  // entries that were overwritten/removed, and restores the catalog clone.
  let registryModPromise = null;
  const loadRegistry = () => {
    if (!registryModPromise) {
      registryModPromise = import('../pages/simulationpage/utils/componentRegistry.js');
    }
    return registryModPromise;
  };
  const captureRegistryState = async () => {
    try {
      const reg = await loadRegistry();
      const dynamic = {};
      for (const t of Object.keys(reg.COMPONENT_REGISTRY || {})) {
        if (reg.BUILTIN_COMPONENT_TYPES?.has(t)) continue;
        // Builtin wokwi-*/openhw-* aliases carry hiddenAlias and are not
        // in BUILTIN_COMPONENT_TYPES — exclude them from "dynamic" too.
        if (reg.COMPONENT_REGISTRY[t]?.manifest?.hiddenAlias) continue;
        dynamic[t] = {
          entry: reg.COMPONENT_REGISTRY[t],
          pinDefs: reg.LOCAL_PIN_DEFS?.[t],
          raw: reg.COMPONENT_RAW_SOURCES?.[t],
        };
      }
      return { dynamic, catalog: cloneSafe(reg.LOCAL_CATALOG || []) };
    } catch {
      return null; // registry unavailable — undo still restores the rest
    }
  };
  const restoreRegistryState = async (snapState) => {
    const unregistered = [];
    const restored = [];
    if (!snapState) return { unregistered, restored };
    try {
      const reg = await loadRegistry();
      const before = new Set(Object.keys(snapState.dynamic || {}));
      for (const t of Object.keys(reg.COMPONENT_REGISTRY || {})) {
        if (reg.BUILTIN_COMPONENT_TYPES?.has(t)) continue;
        if (reg.COMPONENT_REGISTRY[t]?.manifest?.hiddenAlias) continue;
        if (!before.has(t)) {
          reg.removeComponentFromRegistry(t);
          unregistered.push(t);
        }
      }
      for (const [t, saved] of Object.entries(snapState.dynamic || {})) {
        if (reg.COMPONENT_REGISTRY[t] !== saved.entry) {
          reg.COMPONENT_REGISTRY[t] = saved.entry;
          if (saved.pinDefs !== undefined) reg.LOCAL_PIN_DEFS[t] = saved.pinDefs;
          else delete reg.LOCAL_PIN_DEFS[t];
          if (saved.raw !== undefined) reg.COMPONENT_RAW_SOURCES[t] = saved.raw;
          else delete reg.COMPONENT_RAW_SOURCES[t];
          restored.push(t);
        }
      }
      // An empty snapshot catalog means "registry not loaded yet when the
      // snapshot was taken" (the builtin catalog is built atomically), not
      // "catalog was empty" — restoring it would wipe the builtin palette.
      if (Array.isArray(snapState.catalog) && snapState.catalog.length > 0) {
        reg.LOCAL_CATALOG.length = 0;
        for (const g of cloneSafe(snapState.catalog) || []) reg.LOCAL_CATALOG.push(g);
        try { reg.sortCatalog(reg.LOCAL_CATALOG); } catch { /* catalog order is cosmetic */ }
      }
      if (unregistered.length || restored.length) {
        // Palette/catalog UI keys off this counter (SimulatorPage bump).
        try { onComponentApplied?.(); } catch { /* cosmetic */ }
      }
      return { unregistered, restored };
    } catch (err) {
      return { unregistered, restored, error: String(err?.message || err) };
    }
  };
  // Panel/test probe (not an MCP tool): which dynamic types + catalog
  // entries currently exist. Used to verify undo unregisters injections.
  const getRegistryProbe = async () => {
    try {
      const reg = await loadRegistry();
      const dynamicTypes = Object.keys(reg.COMPONENT_REGISTRY || {})
        .filter((t) => !reg.BUILTIN_COMPONENT_TYPES?.has(t) && !reg.COMPONENT_REGISTRY[t]?.manifest?.hiddenAlias);
      const catalogTypes = [];
      for (const g of reg.LOCAL_CATALOG || []) {
        for (const i of g.items || []) if (i?.type) catalogTypes.push(i.type);
      }
      return { dynamicTypes, catalogTypes, catalogCount: catalogTypes.length };
    } catch (err) {
      return { dynamicTypes: [], catalogTypes: [], catalogCount: 0, error: String(err?.message || err) };
    }
  };
  const pushUndo = async (label) => {
    try {
      const snap = {
        label,
        components: cloneSafe(componentsRef.current || []),
        wires: cloneSafe(wiresRef.current || []),
        projectFiles: cloneSafe(fileStore().projectFiles || []),
        registry: await captureRegistryState(),
      };
      if (snap.components && snap.wires && snap.projectFiles) {
        undoStack.push(snap);
        if (undoStack.length > UNDO_DEPTH) undoStack.shift();
      }
    } catch { /* undo is best-effort, never blocks the mutation */ }
  };
  const normalizeFilePath = (p) => {
    const raw = String(p || '').trim().replace(/\\/g, '/').replace(/^\/+/, '');
    const parts = raw.split('/').filter((s) => s && s !== '.');
    if (!parts.length || parts.includes('..')) return null;
    return parts.join('/');
  };
  const findFile = (path) => {
    const norm = normalizeFilePath(path);
    if (!norm) return null;
    const files = fileStore().projectFiles || [];
    return files.find((f) => f.id === norm || f.path === norm) || null;
  };
  // Write via the same store setters the editor uses (setFileContent syncs
  // the active code buffer; new files go through setProjectFiles and a
  // board main file is opened so the Monaco tab appears — mirrors
  // OpenHWE2E.setupCircuit's file→active→buffer order).
  const writeProjectFile = (path, content) => {
    const store = fileStore();
    const existing = findFile(path);
    if (existing) {
      store.setFileContent(existing.id, content);
      return { created: false, id: existing.id };
    }
    const norm = normalizeFilePath(path);
    const rec2 = {
      id: norm, path: norm, name: norm.split('/').pop(),
      kind: 'code', content: String(content), dirty: true,
    };
    store.setProjectFiles((prev) => [...(prev || []), rec2]);
    try {
      const boardMatch = norm.match(/^project\/([^/]+)\/([^/]+)$/);
      const boardComp = boardMatch
        ? (componentsRef.current || []).find((c) => String(c.id) === boardMatch[1])
        : null;
      if (boardComp && /\.(ino|py|asm)$/i.test(boardMatch[2])) {
        store.openCodeFile(norm);
      }
    } catch { /* tab-open is cosmetic */ }
    return { created: true, id: norm };
  };

  const getProject = () => ({
    components: (componentsRef.current || []).map((c) => ({
      id: c.id, type: c.type, attrs: c.attrs || {}, x: c.x, y: c.y,
    })),
    wires: (wiresRef.current || []).map((w) => ({ from: w.from, to: w.to })),
    boards: (componentsRef.current || [])
      .filter((c) => /arduino|pico|esp32|nano|mega|attiny|stm32/i.test(String(c.type || '')))
      .map((c) => ({ id: c.id, type: c.type })),
    firmwareRefs: [],
  });

  // place→wire race: setComponents is async; componentsRef mirrors state on
  // the next render. External agents fire place/wire back-to-back over the
  // relay, so id-lookup tools wait briefly for the mirror to catch up.
  const waitForComponent = async (id, timeoutMs = 3000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      if ((componentsRef.current || []).some((c) => String(c.id) === String(id))) return true;
      await new Promise((r) => setTimeout(r, 50));
    }
    return (componentsRef.current || []).some((c) => String(c.id) === String(id));
  };

  const validate = () => {
    try {
      const r = runUnifiedValidation({
        components: componentsRef.current || [],
        wires: wiresRef.current || [],
      });
      return {
        safe: !!(r?.safe ?? r?.physicsSafe ?? true),
        errors: r?.errors || [],
        healthScore: r?.healthScore ?? null,
      };
    } catch (err) {
      return { safe: false, errors: [{ message: String(err?.message || err) }], healthScore: null };
    }
  };

  const tools = {
    'agent.getProject': async () => getProject(),

    'agent.place': async (args) => {
      const { COMPONENT_REGISTRY } = await import('../pages/simulationpage/utils/componentRegistry.js');
      const item = COMPONENT_REGISTRY[args.type];
      if (!item) return { ok: false, error: `unknown type: ${args.type}` };
      const usedIds = new Set([
        ...(componentsRef.current || []).map((c) => String(c.id || '')),
        ...allocatedPlaceIds,
      ]);
      let n = 1;
      while (usedIds.has(`${args.type}-${n}`)) n += 1;
      const id = `${args.type}-${n}`;
      allocatedPlaceIds.add(id);
      const comp = {
        id,
        type: args.type,
        label: item.label || args.type,
        x: Number(args.x) || 100,
        y: Number(args.y) || 100,
        w: item.w || 60,
        h: item.h || 60,
        attrs: { ...(args.attrs || {}) },
      };
      setComponents((prev) => [...prev, comp]);
      return { ok: true, id, warnings: [], project: getProject(), validation: validate() };
    },

    'agent.move': async (args) => {
      await waitForComponent(args.id);
      setComponents((prev) => prev.map((c) => (
        c.id === args.id ? { ...c, x: Number(args.x), y: Number(args.y) } : c
      )));
      return { ok: true, project: getProject() };
    },

    'agent.delete': async (args) => {
      await waitForComponent(args.id);
      const removed = [];
      setComponents((prev) => prev.filter((c) => {
        if (c.id === args.id) { removed.push(c.id); return false; }
        return true;
      }));
      setWires((prev) => prev.filter((w) => {
        const s = `${w.from} ${w.to}`;
        if (s.includes(args.id)) { removed.push(`wire:${w.from}->${w.to}`); return false; }
        return true;
      }));
      return { ok: true, removed, project: getProject() };
    },

    'agent.setAttr': async (args) => {
      await waitForComponent(args.id);
      setComponents((prev) => prev.map((c) => (
        c.id === args.id ? { ...c, attrs: { ...(c.attrs || {}), [args.key]: args.value } } : c
      )));
      return { ok: true, project: getProject() };
    },

    'agent.wire': async (args) => {
      const [fromId, fromPin] = String(args.from || '').split(':');
      const [toId, toPin] = String(args.to || '').split(':');
      await waitForComponent(fromId);
      await waitForComponent(toId);
      const comps = componentsRef.current || [];
      if (!comps.some((c) => c.id === fromId)) return { ok: false, error: `unknown component: ${fromId}` };
      if (!comps.some((c) => c.id === toId)) return { ok: false, error: `unknown component: ${toId}` };
      if (!fromPin || !toPin) return { ok: false, error: 'wire endpoints must be id:pin' };
      const wire = { id: `w-${Date.now()}-${Math.floor(Math.random() * 1e6)}`, from: args.from, to: args.to };
      setWires((prev) => [...prev, wire]);
      return { ok: true, wire, project: getProject(), validation: validate() };
    },

    'agent.unwire': async (args) => {
      setWires((prev) => prev.filter((w) => !(w.from === args.from && w.to === args.to)));
      return { ok: true, project: getProject() };
    },

    'agent.validateCircuit': async () => validate(),

    'agent.readComponent': async (args) => {
      try {
        const ns = await ensureEmulatorRegistry();
        let entry = Object.values(ns).find((e) => e?.manifest?.type === args.type);
        if (!entry) {
          // Dynamically created/applied components (agent.createComponent +
          // agent.applyComponent) live in COMPONENT_REGISTRY, not in the
          // emulator bundle namespace — without this fallback readComponent
          // reports every custom type as unknown.
          try {
            const { COMPONENT_REGISTRY } = await import('../pages/simulationpage/utils/componentRegistry.js');
            const dyn = COMPONENT_REGISTRY[args.type];
            if (dyn?.manifest) {
              entry = { manifest: dyn.manifest, LogicClass: dyn.LogicClass || dyn.logicCode, validation: dyn.validation };
            }
          } catch { /* fall through to unknown type */ }
        }
        if (!entry) return { ok: false, error: `unknown type: ${args.type}` };
        return {
          ok: true,
          manifest: entry.manifest || null,
          hasLogic: !!entry.LogicClass,
          hasValidation: !!(entry.validation?.rules?.length),
          pins: (entry.manifest?.pins || []).map((p) => (typeof p === 'string' ? p : p?.id)),
        };
      } catch (err) {
        return { ok: false, error: String(err?.message || err) };
      }
    },

    'agent.reloadComponents': async (args) => {
      try {
        const { validateComponentManifest } = await import(
          '@openhw/emulator/src/components/component-schema.js'
        );
        const ns = await ensureEmulatorRegistry();
        const out = [];
        for (const type of args.types || []) {
          let entry = Object.values(ns).find((e) => e?.manifest?.type === type);
          if (!entry) {
            // Same dynamic-registry fallback as agent.readComponent.
            try {
              const { COMPONENT_REGISTRY } = await import('../pages/simulationpage/utils/componentRegistry.js');
              const dyn = COMPONENT_REGISTRY[type];
              if (dyn?.manifest) entry = { manifest: dyn.manifest, LogicClass: dyn.LogicClass || dyn.logicCode };
            } catch { /* fall through */ }
          }
          if (!entry) { out.push({ type, manifestOk: false, errors: ['not in registry'] }); continue; }
          const r = validateComponentManifest(entry.manifest || {});
          out.push({
            type,
            manifestOk: !!r.valid,
            logicOk: !!entry.LogicClass,
            pins: (entry.manifest?.pins || []).map((p) => (typeof p === 'string' ? p : p?.id)),
            errors: r.errors || [],
          });
        }
        return { ok: true, results: out };
      } catch (err) {
        return { ok: false, error: String(err?.message || err) };
      }
    },

    'agent.setFirmware': async (args) => {
      // Firmware is consumed at START from the editor store; record the
      // intent so agent.run picks it up. Hex blobs travel by reference
      // through the existing START path, never as giant relay args.
      if (codeRef && args.hex !== undefined) {
        try { codeRef.current = String(args.hex); } catch { /* ignore */ }
      }
      return { ok: true, boardId: args.boardId };
    },

    // Full-telemetry run loop (relay AGENT_LOOP.md §1): setup is done by the
    // caller (place/wire/setFirmware or the OpenHWE2E harness); here we arm
    // the worker recorder + main-thread telemetry, run the REAL handleRun,
    // wait, then return worker trace + main-thread telemetry + pins + serial.
    'agent.run': async (args, opts) => {
      const emitProgress = (pct, note) => { try { opts?.onProgress?.({ pct, note }); } catch { /* progress is cosmetic */ } };
      emitProgress(10, 'run: arming capture');
      // Cap raised 30s -> 180s: the relay now keeps long calls alive with
      // tools/progress heartbeats (overall cap 10 min), so a 35s+ budget
      // is legitimate; 180s stays a sane absolute ceiling for one run.
      const budgetMs = Math.max(500, Math.min(180000, Number(args?.capture?.budgetMs) || Number(args?.forMs) || 3000));
      const watch = args?.capture?.watch || {};
      const selectIds = Array.isArray(args?.selectTelemetry)
        ? args.selectTelemetry
        : Array.isArray(watch.components)
          ? watch.components.map((c) => String(c?.id || c)).filter(Boolean)
          : [];
      const serialNeedle = args?.serialNeedle ?? null;
      const mode = args?.telemetryMode || 'detail';
      // Live mirror first (refreshed every render by SimulatorPage), then
      // the injected ref, then fail. Never cache the fn — handleRun is a
      // plain per-render const and a stale copy compiles empty firmware.
      const liveRun = (typeof window !== 'undefined' && window.__openhwRunRef?.current) || null;
      const runFn = (typeof liveRun === 'function' && liveRun)
        || handleRunRef?.current
        || null;
      if (typeof runFn !== 'function') {
        return { ok: false, error: 'run unavailable: handleRun not ready' };
      }
      // Arm worker recorder (watch-scoped) + main-thread telemetry selection.
      try {
        workerRef?.current?.postMessage({ type: 'AGENT_START_CAPTURE', watch });
      } catch { /* worker may not exist yet — handleRun creates it */ }
      try {
        if (selectIds.length && typeof setSelectedTelemetryComponentIds === 'function') {
          setSelectedTelemetryComponentIds(selectIds);
        }
        // Seed watched params for the selection (default ['all'] only where
        // unset — mirrors the e2e harness in SimulatorPage): the worker
        // reads these keys at SAB-shrink time to decide which components
        // keep full rich frames. Without this, selected components freeze
        // at their hydration-frame telemetry for the whole run.
        if (selectIds.length && typeof setTelemetryWatchedParamsMap === 'function') {
          try {
            setTelemetryWatchedParamsMap((prev) => {
              const m = { ...(prev || {}) };
              for (const id of selectIds) {
                if (m[id] === undefined) m[id] = ['all'];
              }
              return m;
            });
          } catch { /* telemetry seeding never blocks the run */ }
        }
        if (typeof setComponentTelemetryEnabled === 'function') setComponentTelemetryEnabled(true);
        if (mode && typeof setTelemetryMode === 'function') setTelemetryMode(mode);
      } catch { /* telemetry arming never blocks the run */ }
      // Stop any previous run first (same reason as OpenHWE2E.run: the
      // serial history is append-only, so a stale mark would leak).
      try {
        const stopFn = handleStopRef?.current;
        if (typeof stopFn === 'function') stopFn();
      } catch { /* ignore */ }
      await new Promise((r) => setTimeout(r, 1500));
      const serialMark = serialHistoryRef?.current?.length || 0;
      const t0 = Date.now();
      emitProgress(40, 'run: starting simulator (compile + boot can take a while)');
      try {
        await runFn({});
      } catch (err) {
        return { ok: false, error: `handleRun threw: ${err?.message || err}` };
      }
      // Re-arm now that the worker exists: the pre-run AGENT_START_CAPTURE
      // above was posted before handleRun created the worker (first run in
      // a fresh page) and was dropped. The worker processes START's async
      // init before stepping runners, so this lands before firmware runs.
      try {
        workerRef?.current?.postMessage({ type: 'AGENT_START_CAPTURE', watch });
      } catch { /* ignore */ }
      emitProgress(60, `run: capturing for ${budgetMs}ms budget`);
      await new Promise((r) => setTimeout(r, budgetMs));
      emitProgress(90, 'run: budget elapsed, collecting trace + telemetry');
      const traceRes = await requestWorkerTrace(workerRef, { sinceSeq: 0, limit: 500 });
      const serialNew = (serialHistoryRef?.current || [])
        .slice(serialMark)
        .map((e) => String(e?.text ?? e ?? ''));
      const serialText = serialNew.join('');
      const pins = JSON.parse(JSON.stringify(renderPinsByBoardRef?.current || {}));
      let telemetry = [];
      try {
        telemetry = (typeof window !== 'undefined' && window.OpenHWTelemetry?.getLatestTelemetry?.()) || [];
      } catch { telemetry = []; }
      let pass = true;
      const reasons = [];
      if (serialNeedle && !serialText.includes(String(serialNeedle))) {
        pass = false;
        reasons.push(`serial missing needle: ${serialNeedle}`);
      }
      if (!serialText.trim()) {
        pass = false;
        reasons.push('no serial output captured');
      }
      return {
        ok: true,
        pass,
        reasons,
        wallMs: Date.now() - t0,
        running: !!isRunningRef?.current,
        serial: serialText.slice(0, 4000),
        serialLines: serialNew.length,
        pins,
        telemetry: Array.isArray(telemetry) ? telemetry.slice(0, 50) : telemetry,
        telemetryCount: Array.isArray(telemetry) ? telemetry.length : 0,
        trace: traceRes?.ok === false ? null : traceRes,
        traceError: traceRes?.ok === false ? traceRes.error : null,
        runId: `run-${t0}`,
        budgetMs,
      };
    },

    'agent.stop': async () => {
      rec.pushRunEvent('STOPPED', 'agent.stop');
      rec.stopCapture();
      try {
        workerRef?.current?.postMessage({ type: 'AGENT_STOP_CAPTURE' });
      } catch { /* ignore */ }
      const stopFn = handleStopRef?.current;
      if (typeof stopFn === 'function') {
        try { stopFn(); } catch { /* ignore */ }
      } else if (workerRef?.current && isRunningRef?.current) {
        workerRef.current.postMessage({ type: 'STOP' });
      }
      return { ok: true, running: !!isRunningRef?.current };
    },

    'agent.interact': async (args) => {
      if (workerRef?.current && isRunningRef?.current) {
        workerRef.current.postMessage({ type: 'INTERACT', compId: args.compId, event: args.event });
      }
      rec.pushRunEvent('INTERACT', `${args.compId}:${args.event}`);
      return { ok: true };
    },

    'agent.serialInput': async (args) => {
      if (workerRef?.current && isRunningRef?.current) {
        workerRef.current.postMessage({
          type: 'SERIAL_INPUT', data: args.bytes, targetBoardId: args.boardId,
        });
      }
      return { ok: true };
    },

    'agent.startCapture': async (args) => {
      rec.startCapture(args.watch || {});
      try {
        workerRef?.current?.postMessage({ type: 'AGENT_START_CAPTURE', watch: args.watch || {} });
      } catch { /* worker may not exist yet */ }
      return { ok: true };
    },

    // Worker trace is authoritative (pins/serial/components with cycle
    // stamps). Main-thread rec is the fallback when the worker is gone.
    'agent.getTrace': async (args) => {
      const t = await requestWorkerTrace(workerRef, {
        sinceSeq: Number(args?.sinceSeq) || 0,
        limit: Number(args?.limit) || 500,
      });
      if (t?.ok === false && t?.events === undefined) {
        const local = rec.getTrace(Number(args?.sinceSeq) || 0, Number(args?.limit) || 500);
        return { ok: true, ...local, source: 'main-fallback', traceError: t.error };
      }
      return { ok: true, ...t, source: 'worker' };
    },

    'agent.assert': async (args) => {
      // Assert against the WORKER trace (authoritative, cycle-stamped).
      const t = await requestWorkerTrace(workerRef, { sinceSeq: 0, limit: 2000 });
      const trace = t?.events !== undefined ? t : rec.getTrace(0, 2000);
      // Pin-state fallback for expectations with no PinChange event()
      // (constant-HIGH pins, analog-valued pins, sense/input pins the trace
      // tap never emits): snapshot render pins (booleans), enriched with
      // numeric analogVoltages from board telemetry when present.
      const pinFallback = {};
      try {
        const rp = renderPinsByBoardRef?.current || {};
        for (const [bid, pins] of Object.entries(rp)) {
          if (pins && typeof pins === 'object') pinFallback[String(bid)] = { ...(pinFallback[String(bid)] || {}), ...pins };
        }
      } catch { /* fallback is best-effort */ }
      try {
        const tele = (typeof window !== 'undefined' && window.OpenHWTelemetry?.getLatestTelemetry?.()) || [];
        const wiresNow = wiresRef?.current || [];
        for (const e of Array.isArray(tele) ? tele : []) {
          const av = e?.details?.state?.analogVoltages;
          if (!av || typeof av !== 'object') continue;
          const bid = String(e.id || 'default');
          pinFallback[bid] = pinFallback[bid] || {};
          for (const [pin, v] of Object.entries(av)) {
            if (typeof v === 'number') pinFallback[bid][String(pin)] = v;
          }
          // Wire-aware sense-pin resolution: ARM runners never publish
          // input/sense pins into pinStates (no trace events, empty render
          // pins), but the wired component's pin voltage is observable in
          // its telemetry analogVoltages. Map boardPin -> componentPin
          // through the wire list so PinChange expectations on sense pins
          // evaluate against the driving component's actual voltage.
          const entryId = String(e.id || '');
          for (const w of wiresNow) {
            const from = String(w?.from || ''); const to = String(w?.to || '');
            const fromComp = from.split(':')[0]; const fromPin = from.split(':').slice(1).join(':');
            const toComp = to.split(':')[0]; const toPin = to.split(':').slice(1).join(':');
            if (fromComp === entryId && typeof av[fromPin] === 'number') {
              pinFallback[toComp] = pinFallback[toComp] || {};
              pinFallback[toComp][toPin] = av[fromPin];
            }
            if (toComp === entryId && typeof av[toPin] === 'number') {
              pinFallback[fromComp] = pinFallback[fromComp] || {};
              pinFallback[fromComp][fromPin] = av[toPin];
            }
          }
        }
      } catch { /* fallback is best-effort */ }
      const verdicts = evaluateAssertions(args.assertions || [], trace, pinFallback);
      return { ok: true, verdicts, dropped: trace.dropped, source: t?.events !== undefined ? 'worker' : 'main-fallback' };
    },

    // Full-telemetry snapshot: canvas model + serial + pins + component
    // telemetry (formatted {id,type,summary,details,status} per selected
    // component — the debugging signal) + live OOP states + worker trace.
    'agent.snapshot': async () => {
      const t = await requestWorkerTrace(workerRef, { sinceSeq: 0, limit: 50 });
      const trace = t?.events !== undefined ? t : rec.getTrace(0, 50);
      let telemetry = [];
      try {
        telemetry = (typeof window !== 'undefined' && window.OpenHWTelemetry?.getLatestTelemetry?.()) || [];
      } catch { telemetry = []; }
      return {
        ok: true,
        project: getProject(),
        running: !!isRunningRef?.current,
        serialLines: (serialHistoryRef?.current || []).length,
        serialTail: (serialHistoryRef?.current || []).slice(-20).map((e) => String(e?.text ?? e ?? '')),
        pins: JSON.parse(JSON.stringify(renderPinsByBoardRef?.current || {})),
        liveOop: JSON.parse(JSON.stringify(liveOopStatesRef?.current || {})),
        telemetry: Array.isArray(telemetry) ? telemetry.slice(0, 50) : telemetry,
        telemetryCount: Array.isArray(telemetry) ? telemetry.length : 0,
        traceHead: (trace.events || []).slice(0, 50),
        dropped: trace.dropped,
        traceSource: t?.events !== undefined ? 'worker' : 'main-fallback',
      };
    },

    // ── v1 additive tools: files / compile / components / memory ─────────
    'agent.getFiles': async (args) => {
      const prefix = args?.prefix ? normalizeFilePath(args.prefix) : null;
      const files = (fileStore().projectFiles || [])
        .filter((f) => !prefix || String(f.path || f.id || '').startsWith(prefix))
        .map((f) => ({
          id: f.id, path: f.path, name: f.name, kind: f.kind || null,
          bytes: String(f.content || '').length, dirty: !!f.dirty,
        }));
      return { ok: true, files, count: files.length };
    },

    'agent.readFile': async (args) => {
      const f = findFile(args.path);
      if (!f) return { ok: false, error: `file not found: ${args.path}` };
      const content = String(f.content || '');
      const truncated = content.length > AGENT_FILE_CAP_BYTES;
      return {
        ok: true, path: f.path || f.id, name: f.name, kind: f.kind || null,
        bytes: content.length,
        content: truncated ? content.slice(0, AGENT_FILE_CAP_BYTES) : content,
        truncated,
      };
    },

    'agent.writeFile': async (args) => {
      const norm = normalizeFilePath(args.path);
      if (!norm) return { ok: false, error: `invalid path: ${args.path}` };
      const content = String(args.content ?? '');
      if (content.length > AGENT_FILE_CAP_BYTES) {
        return { ok: false, error: `content exceeds ${AGENT_FILE_CAP_BYTES}-byte cap (${content.length})` };
      }
      const r = writeProjectFile(norm, content);
      return { ok: true, path: norm, created: r.created, bytes: content.length };
    },

    'agent.patchFile': async (args) => {
      const f = findFile(args.path);
      if (!f) return { ok: false, error: `file not found: ${args.path}` };
      const content = String(f.content || '');
      const find = String(args.find ?? '');
      if (!find) return { ok: false, error: 'empty find string' };
      const expected = args.expectedCount === undefined ? 1 : Number(args.expectedCount);
      const count = content.split(find).length - 1;
      if (count !== expected) {
        return { ok: false, error: `patch guard: expected ${expected} occurrence(s) of find, found ${count}` };
      }
      const next = content.split(find).join(String(args.replace ?? ''));
      if (next.length > AGENT_FILE_CAP_BYTES) {
        return { ok: false, error: `patched content exceeds ${AGENT_FILE_CAP_BYTES}-byte cap` };
      }
      fileStore().setFileContent(f.id, next);
      return { ok: true, path: f.path || f.id, replacements: count, bytes: next.length };
    },

    'agent.deleteFile': async (args) => {
      const f = findFile(args.path);
      if (!f) return { ok: false, error: `file not found: ${args.path}` };
      // Store's own delete path (tabs/active sync included) — the editor's
      // only delete route, so no second implementation.
      fileStore().deleteCodeFile(f.id);
      return { ok: true, deleted: f.path || f.id };
    },

    'agent.compile': async (args, opts) => {
      // Progress phases: the bridge forwards these as tools/progress so the
      // relay heartbeat keeps cold compiles (ESP32 can take minutes) alive
      // well past the old 30s ceiling.
      const emitProgress = (pct, note) => { try { opts?.onProgress?.({ pct, note }); } catch { /* progress is cosmetic */ } };
      emitProgress(10, 'compile: locating board');
      const comps = componentsRef.current || [];
      const boards = comps.filter((c) => /arduino|pico|esp32|nano|mega|attiny|stm32|rp2040|microbit|nrf52/i.test(String(c.type || '')));
      const boardId = args?.boardId || boards[0]?.id;
      const boardComp = comps.find((c) => String(c.id) === String(boardId));
      if (!boardComp) return { ok: false, error: `board not found: ${boardId || '(none on canvas)'}` };
      try {
        emitProgress(25, 'compile: gathering board files');
        const [{ getBoardCompileFiles }, { resolveBoardFqbnForComponent, normalizeBoardKind }, { compileCode }] = await Promise.all([
          import('../utils/projectCompilerUtils.js'),
          import('../pages/simulationpage/utils/hardwareUtils.js'),
          import('../services/simulatorService.js'),
        ]);
        const unit = getBoardCompileFiles(
          { projectFiles: fileStore().projectFiles || [], components: comps },
          String(boardId),
        );
        emitProgress(40, `compile: board files gathered (${unit?.mainFilePath || 'no main file'})`);
        const fqbn = resolveBoardFqbnForComponent(boardComp, normalizeBoardKind(boardComp.type || ''));
        emitProgress(55, `compile: compiling for ${fqbn}`);
        if (!String(unit?.mainCode || '').trim()) {
          return {
            ok: false, boardId: String(boardId), fqbn, compileSource: null,
            error: `no sketch code for board ${boardId} (main: ${unit?.mainFilePath || 'none'})`,
            language: unit?.language || null, mainFilePath: unit?.mainFilePath || null,
          };
        }
        const result = await compileCode({
          code: unit.mainCode,
          files: unit.files || [],
          fqbn,
          board: String(boardId),
          sketchName: unit.sketchName || String(boardId),
          target: normalizeBoardKind(boardComp.type || ''),
          artifacts: ['hex', 'elf'],
        });
        emitProgress(90, 'compile: compiler returned, shaping result');
        const artifactType = result?.hex ? 'hex' : (result?.buildId ? 'buildId' : null);
        return {
          ok: !!artifactType,
          boardId: String(boardId), fqbn,
          compileSource: result?.compileSource || null,
          artifactType,
          hexLength: result?.hex ? String(result.hex).length : 0,
          language: unit.language || null,
          mainFilePath: unit.mainFilePath || null,
          errors: artifactType ? [] : ['compile returned no artifact'],
        };
      } catch (err) {
        return {
          ok: false, boardId: String(boardId), compileSource: null,
          errors: [String(err?.message || err).slice(0, 2000)],
        };
      }
    },

    'agent.createComponent': async (args) => {
      const folder = String(args.type || '').trim().split('/').pop();
      if (!folder || !/^[a-z0-9][a-z0-9-_]*$/i.test(folder)) {
        return { ok: false, error: `invalid component type/folder: ${args.type}` };
      }
      const prefix = `${COMPONENTS_ROOT}/${folder}/`;
      const files = fileStore().projectFiles || [];
      const existing = files.filter((f) => String(f.path || f.id || '').startsWith(prefix));
      if (existing.length && !args?.overwrite) {
        return { ok: false, error: `component folder already exists: ${prefix} (${existing.length} files; pass overwrite:true)` };
      }
      const fresh = buildStarterProjectFiles(folder, {
        label: args.label, description: args.description,
        pins: Array.isArray(args.pins) ? args.pins : undefined,
      });
      const kept = args?.overwrite
        ? files.filter((f) => !String(f.path || f.id || '').startsWith(prefix))
        : files;
      fileStore().setProjectFiles([...kept, ...fresh]);
      return {
        ok: true, type: folder,
        created: fresh.map((f) => f.path),
        replaced: existing.length,
      };
    },

    'agent.applyComponent': async (args) => {
      const folder = String(args.type || '').trim().split('/').pop();
      if (!folder) return { ok: false, errors: [`invalid component type: ${args.type}`] };
      const prefix = `${COMPONENTS_ROOT}/${folder}/`;
      const all = fileStore().projectFiles || [];
      const pick = (...leaves) => {
        // Must require the folder prefix: slicing by length alone also
        // matches same-length sibling folders (e.g. applying folder
        // "mcp-wasm-xform" picked mcp-pushbutton's files, both 14 chars).
        const f = all.find((x) => {
          const p = String(x.path || x.id || '');
          return p.startsWith(prefix) && leaves.includes(p.slice(prefix.length));
        });
        return f ? String(f.content || '') : null;
      };
      const manifestStr = pick('manifest.json');
      const uiStr = pick('ui.tsx', 'ui.jsx');
      const logicStr = pick('logic.ts', 'logic.js');
      const validationStr = pick('validation.ts', 'validation.js');
      const indexStr = pick('index.ts', 'index.js');
      const errors = [];
      if (!manifestStr) errors.push('missing manifest.json');
      if (!uiStr) errors.push('missing ui.tsx');
      if (!logicStr) errors.push('missing logic.ts');
      if (!validationStr) errors.push('missing validation.ts');
      if (!indexStr) errors.push('missing index.ts');
      if (errors.length) return { ok: false, type: folder, errors };
      let manifest;
      try { manifest = JSON.parse(manifestStr); }
      catch (err) { return { ok: false, type: folder, errors: [`manifest.json parse: ${err?.message || err}`] }; }
      try {
        const { validateComponentManifest } = await import('@openhw/emulator/src/components/component-schema.js');
        const v = validateComponentManifest(manifest);
        for (const e of (v?.errors || [])) errors.push(String(e));
        if (!v?.valid) return { ok: false, type: manifest.type || folder, errors };
      } catch (err) {
        errors.push(`manifest validation unavailable: ${err?.message || err}`);
        return { ok: false, type: manifest.type || folder, errors };
      }
      try {
        // Same path as ZIP upload: transpile → safety asserts → inject.
        const [{ getBabel }, { assertSafeDynamicModule }, { injectComponentsIntoRegistry }, { COMPONENT_REGISTRY }] = await Promise.all([
          import('../pages/simulationpage/utils/exportUtils.js'),
          import('../pages/simulationpage/utils/dynamicModuleGuard.js'),
          import('../pages/simulationpage/utils/componentRegistry.js'),
          import('../pages/simulationpage/utils/componentRegistry.js'),
        ]);
        const Babel = await getBabel();
        const transpiledUI = Babel.transform(uiStr, { filename: 'ui.tsx', presets: ['react', 'typescript', 'env'] }).code;
        const transpiledLogic = Babel.transform(logicStr, { filename: 'logic.ts', presets: ['typescript', 'env'] }).code;
        assertSafeDynamicModule(transpiledUI, 'ui.tsx');
        assertSafeDynamicModule(transpiledLogic, 'logic.ts');
        injectComponentsIntoRegistry([{
          id: folder, manifest, transpiledUI, transpiledLogic,
          uiRaw: uiStr, logicRaw: logicStr, validationRaw: validationStr, indexRaw: indexStr,
        }]);
        const registered = !!COMPONENT_REGISTRY[manifest.type];
        if (!registered) {
          return { ok: false, type: manifest.type || folder, errors: [...errors, 'UI module registered no component (no valid export?)'] };
        }
        try { onComponentApplied?.(); } catch { /* catalog bump is cosmetic */ }
        return { ok: true, type: manifest.type, errors, pins: (manifest.pins || []).map((p) => (typeof p === 'string' ? p : p?.id)) };
      } catch (err) {
        return { ok: false, type: manifest.type || folder, errors: [...errors, String(err?.message || err)] };
      }
    },

    'agent.telemetrySummary': async (args) => {
      let telemetry = [];
      try {
        telemetry = (typeof window !== 'undefined' && window.OpenHWTelemetry?.getLatestTelemetry?.()) || [];
      } catch { telemetry = []; }
      const all = Array.isArray(telemetry) ? telemetry : [];
      const want = Array.isArray(args?.componentIds) && args.componentIds.length
        ? new Set(args.componentIds.map(String)) : null;
      const maxComponents = Math.max(1, Math.min(100, Number(args?.maxComponents) || 50));
      const maxBytes = Math.max(1024, Number(args?.maxBytes) || 32768);
      const filtered = want ? all.filter((t) => want.has(String(t?.id))) : all;
      const entries = [];
      let bytes = 0;
      let truncated = false;
      for (const t of filtered.slice(0, maxComponents)) {
        const base = {
          id: t?.id, type: t?.type || null,
          summary: String(t?.summary || '').slice(0, 500),
          status: t?.status || null,
        };
        let entry = base;
        const withDetails = { ...base, details: t?.details ?? null };
        if (JSON.stringify(withDetails).length + bytes <= maxBytes) entry = withDetails;
        const n = JSON.stringify(entry).length;
        if (bytes + n > maxBytes) { truncated = true; break; }
        bytes += n;
        entries.push(entry);
      }
      if (filtered.length > maxComponents) truncated = true;
      const serialTail = (serialHistoryRef?.current || []).slice(-20)
        .map((e) => String(e?.text ?? e ?? '')).join('').slice(-4000);
      return {
        ok: true,
        running: !!isRunningRef?.current,
        components: entries,
        omitted: Math.max(0, filtered.length - entries.length),
        truncated,
        bytes,
        pins: cloneSafe(renderPinsByBoardRef?.current || {}),
        serialTail,
      };
    },

    'agent.memoryRead': async () => {
      const f = findFile(MEMORY_PATH);
      if (!f) return { ok: true, exists: false, path: MEMORY_PATH, content: '', bytes: 0 };
      const content = String(f.content || '');
      return {
        ok: true, exists: true, path: MEMORY_PATH,
        bytes: content.length,
        content: content.slice(0, AGENT_MEMORY_CAP_BYTES),
        truncated: content.length > AGENT_MEMORY_CAP_BYTES,
      };
    },

    'agent.memoryWrite': async (args) => {
      const incoming = String(args?.content ?? '');
      const mode = args?.mode === 'append' ? 'append' : 'replace';
      const existing = findFile(MEMORY_PATH);
      const base = mode === 'append' && existing ? String(existing.content || '') : '';
      const next = mode === 'append' && base && !base.endsWith('\n') ? `${base}\n${incoming}` : `${base}${incoming}`;
      if (next.length > AGENT_MEMORY_CAP_BYTES) {
        return { ok: false, error: `memory exceeds ${AGENT_MEMORY_CAP_BYTES}-byte cap (${next.length} bytes; trim or split files)` };
      }
      const r = writeProjectFile(MEMORY_PATH, next);
      return { ok: true, path: MEMORY_PATH, mode, created: r.created, bytes: next.length };
    },

    'agent.undoLast': async () => {
      const snap = undoStack.pop();
      if (!snap) return { ok: false, error: 'nothing to undo' };
      try {
        setComponents(() => cloneSafe(snap.components) || []);
        setWires(() => cloneSafe(snap.wires) || []);
        const store = fileStore();
        store.setProjectFiles(cloneSafe(snap.projectFiles) || []);
        try { if (store.activeCodeFileId) store.openCodeFile(store.activeCodeFileId); } catch { /* ignore */ }
        // Registry/catalog: unregister types injected since the snapshot
        // (e.g. by agent.applyComponent) and restore any it overwrote.
        const reg = await restoreRegistryState(snap.registry);
        return {
          ok: true, restored: snap.label, depth: undoStack.length,
          unregisteredTypes: reg.unregistered, restoredTypes: reg.restored,
          ...(reg.error ? { registryError: reg.error } : {}),
        };
      } catch (err) {
        return { ok: false, error: String(err?.message || err) };
      }
    },

    'agent.bridgeStatus': async () => ({
      ok: true, bridge: true, toolsVersion: AGENT_TOOLS_VERSION,
    }),
  };

  const call = async (tool, args, opts = {}) => {
    const t0 = Date.now();
    const v = validateToolCall(tool, args || {});
    if (!v.ok) {
      callLog.push({ t: t0, tool, ok: false, ms: 0, error: v.error });
      return { ok: false, error: v.error };
    }
    // Snapshot before mutating batches so agent.undoLast can restore.
    // Awaited: the snapshot must capture registry state BEFORE injection.
    if (MUTATING_TOOLS.has(tool)) await pushUndo(tool);
    try {
      const r = await tools[tool](args || {}, opts || {});
      const out = r && typeof r.ok === 'boolean' ? r : { ok: true, result: r };
      callLog.push({ t: t0, tool, ok: !!out.ok, ms: Date.now() - t0 });
      if (callLog.length > 100) callLog.shift();
      return out;
    } catch (err) {
      const error = String(err?.message || err);
      callLog.push({ t: t0, tool, ok: false, ms: Date.now() - t0, error });
      if (callLog.length > 100) callLog.shift();
      return { ok: false, error };
    }
  };

  return {
    call, tools, recorder: rec, getProject, validateCircuit: validate,
    getCallLog: () => [...callLog],
    getUndoDepth: () => undoStack.length,
    getRegistryProbe,
  };
}
