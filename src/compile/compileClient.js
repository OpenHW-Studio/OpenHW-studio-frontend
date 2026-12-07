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

let worker = null;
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

function failAll(error) {
  for (const [id, entry] of pending) {
    clearTimeout(entry.timer);
    entry.reject(error);
    pending.delete(id);
  }
}

function terminateWorker(reason) {
  clearIdleTimer();
  if (!worker) return;
  try {
    worker.terminate();
  } catch {
    // already gone
  }
  worker = null;
  failAll(new BrowserCompileError('E_BROWSER_WORKER', reason));
}

function releaseWorkerIfIdle() {
  // Keep the compiled clang.wasm module and extracted core packs warm across
  // consecutive compiles; only release after 5 minutes of inactivity.
  scheduleIdleRelease();
}

function ensureWorker() {
  if (worker) return worker;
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
      releaseWorkerIfIdle();
      entry.resolve(msg);
      return;
    }
    const error = msg.error || {};
    const detail = [error.message, error.stderr].filter(Boolean).join('\n').trim();
    releaseWorkerIfIdle();
    entry.reject(new BrowserCompileError(
      'E_BROWSER_COMPILE',
      detail || 'the in-browser compiler produced no artifact',
    ));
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
