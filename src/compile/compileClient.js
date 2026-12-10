/**
 * compileClient.js — one module worker for the in-browser compiler.
 *
 * The worker is created lazily on the first browser compile and terminated on
 * a crash or timeout. A crashed worker is never reused: the next attempt gets
 * a fresh instance (and therefore a fresh in-memory FS).
 */
import { BrowserCompileError } from './browserSupport.js';

const DEFAULT_TIMEOUT_MS = 180000;
const IDLE_TERMINATE_MS = 5 * 60 * 1000;
// Bound the worker's lifetime by build count, not only by idle time. Every
// per-build cache inside the worker is already released/capped (pack tars
// dropped after each build, object cache byte-capped, reuse record slim), so
// what accumulates across sequential compiles is outside the JS heap: fresh
// clang.wasm Instances and 100 MB-scale pack ArrayBuffers per build leave
// fragmented renderer memory that V8 does not return between builds. Measured
// over 40 sequential ESP32 compiles in one page: JS heaps flat, browser-tree
// RSS still climbing ~1.5 GB -> ~2.7 GB; the field report for this sizing is
// a renderer OOM ("Target page closed") after ~17 large sequential compiles
// in one long-lived page, while fresh-context-per-compile always passes (a
// fresh context is a fresh worker). Recycling below the reported failure
// point costs one Cache-API module reload every Nth compile and resets all
// worker-side retention (module, VFS, object cache) in one step.
const MAX_COMPILES_PER_WORKER = 12;

let worker = null;
let buildsOnWorker = 0;
let idleTimer = null;
let sequence = 0;
const pending = new Map();

function clearIdleTimer() {
  if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function scheduleIdleRelease() {
  clearIdleTimer();
  if (!worker || pending.size > 0) return;
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (!worker || pending.size > 0) return;
    try {
      worker.terminate();
    } catch {
      // already gone
    }
    worker = null;
  }, IDLE_TERMINATE_MS);
}

/**
 * Terminate an idle compiler worker immediately (e.g. when simulation starts)
 * so its clang.wasm and core packs do not compete with the board engine.
 */
/**
 * Terminate an idle compiler worker immediately (e.g. when simulation starts)
 * so its clang.wasm and core packs do not compete with the board engine.
 * Resolves after yielding so the browser can reclaim worker memory and
 * render any "Unloading..." status before starting the simulation worker.
 */
export async function releaseCompilerWorker({ force = false, settleMs = 200 } = {}) {
  clearIdleTimer();
  if (!worker) {
    console.info('[Compile] releaseCompilerWorker: no active worker.');
    return false;
  }
  if (pending.size > 0) {
    if (!force) {
      console.info('[Compile] releaseCompilerWorker: compile still pending, skipping.');
      return false;
    }
    console.info('[Compile] Step 1/3: Force-terminating pending compiler worker...');
    terminateWorker('Compilation stopped by user', 'E_BROWSER_CANCELLED');
    return true;
  }
  console.info('[Compile] Step 1/3: Terminating idle compiler worker...');
  try {
    worker.terminate();
  } catch {
    // already gone
  }
  worker = null;
  console.info(`[Compile] Step 2/3: Waiting ${settleMs}ms for browser to reclaim compiler worker heap...`);
  if (settleMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, settleMs));
  }
  console.info('[Compile] Step 3/3: Compiler worker unloaded (active=' + (worker !== null) + ').');
  return true;
}

export function hasActiveCompilerWorker() {
  return worker !== null;
}

function failAll(error) {
  for (const [id, entry] of pending) {
    clearTimeout(entry.timer);
    entry.reject(error);
    pending.delete(id);
  }
}

function terminateWorker(reason, code = 'E_BROWSER_WORKER') {
  clearIdleTimer();
  if (!worker) return;
  try {
    worker.terminate();
  } catch {
    // already gone
  }
  worker = null;
  failAll(new BrowserCompileError(code, reason));
}

function releaseWorkerIfIdle() {
  // Keep the compiled clang.wasm module and extracted core packs warm across
  // consecutive compiles; only release after 5 minutes of inactivity.
  scheduleIdleRelease();
}

/** Terminate a worn-out worker once it has served MAX_COMPILES_PER_WORKER
 *  builds and nothing is pending; the next compile creates a fresh one.
 *  Returns true when the worker was recycled (idle release skipped). */
function recycleWorkerIfWorn() {
  if (!worker || pending.size > 0 || buildsOnWorker < MAX_COMPILES_PER_WORKER) return false;
  clearIdleTimer();
  try {
    worker.terminate();
  } catch {
    // already gone
  }
  worker = null;
  buildsOnWorker = 0;
  console.info(`[Compile] recycled compiler worker after ${MAX_COMPILES_PER_WORKER} builds (renderer memory hygiene).`);
  return true;
}

function ensureWorker() {
  if (worker) return worker;
  buildsOnWorker = 0;
  worker = new Worker(new URL('./worker/compile-worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (event) => {
    const msg = event.data || {};
    if (msg.type === 'progress') {
      pending.get(msg.id)?.onProgress?.(msg);
      return;
    }
    if (msg.type !== 'result') return;
    const entry = pending.get(msg.id);
    if (!entry) return;
    clearTimeout(entry.timer);
    pending.delete(msg.id);
    if (msg.ok) {
      if (!recycleWorkerIfWorn()) releaseWorkerIfIdle();
      entry.resolve(msg);
      return;
    }
    const error = msg.error || {};
    const detail = [error.message, error.stderr].filter(Boolean).join('\n').trim();
    if (!recycleWorkerIfWorn()) releaseWorkerIfIdle();
    // Forward the failing step summary so failure paths keep the exact
    // clang/ld evidence (previously dropped, leaving only a bare message).
    const err = new BrowserCompileError(
      'E_BROWSER_COMPILE',
      detail || 'the in-browser compiler produced no artifact',
    );
    err.browserCompile = {
      steps: (msg.steps || []).map((st) => ({
        name: st.name, tool: st.tool, exit: st.exit, ms: st.ms, fatal: !!st.fatal,
        stderr: st.stderr || '', stdout: st.stdout || '',
      })),
      totalMs: msg.totalMs ?? null,
    };
    err.diagnostics = msg.error?.diagnostics || null;
    entry.reject(err);
  };
  worker.onmessageerror = () => terminateWorker('compiler worker message could not be decoded');
  worker.onerror = (event) => {
    const message = event?.message || 'compiler worker crashed';
    terminateWorker(message);
  };
  return worker;
}

/**
 * Compile one sketch in the browser worker.
 * @returns {Promise<object>} the worker's `{type:'result', ok:true, ...}` message
 */
export function compileInWorker({ source, cfg }, { onProgress = null, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  clearIdleTimer();
  const instance = ensureWorker();
  buildsOnWorker += 1;
  const id = `browser-${Date.now().toString(36)}-${(sequence += 1).toString(36)}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      terminateWorker(`in-browser compile timed out after ${Math.round(timeoutMs / 1000)} s`);
    }, timeoutMs);
    pending.set(id, { resolve, reject, onProgress, timer });
    try {
      instance.postMessage({ type: 'build', id, mode: 'fqbn', source, cfg });
    } catch (err) {
      clearTimeout(timer);
      pending.delete(id);
      reject(new BrowserCompileError('E_BROWSER_WORKER', `could not start the compiler worker: ${err.message}`, err));
    }
  });
}

export function disposeCompileWorker() {
  terminateWorker('compiler worker disposed');
}

export function compileWorkerIsRunning() {
  return worker !== null;
}
