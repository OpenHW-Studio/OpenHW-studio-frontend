// errorReport.js — automatic error collector for the /report page.
//
// Captures EVERYTHING (user decision 2026-12-09: /report page only, no
// simulator panel): uncaught JS errors, unhandled promise rejections,
// console.warn/error, browser-compile failures/fallbacks, backend-compile
// failures and compile-result side-channel failures.
//
// Entries are deduped by hash(source + message + detail), capped at
// MAX_ENTRIES (oldest dropped), and persisted to IndexedDB (own database,
// same open/transaction pattern as src/compile/runtime/full-storage.js)
// with an in-memory fallback when IndexedDB is unavailable (unit tests,
// private mode).

export const ERROR_SOURCES = Object.freeze([
  'browser-compile',
  'backend-compile',
  'engine',
  'validation',
  'runtime-js',
  'worker',
]);

export const MAX_ERROR_ENTRIES = 1000;

const DB_NAME = 'openhw-error-report';
const DB_VERSION = 1;
const STORE = 'entries';
const MAX_DETAIL_CHARS = 8000;

let entries = [];
const listeners = new Set();
let installed = false;
let uninstallers = [];
let loadPromise = null;
let capturing = false;
let idCounter = 0;

function nowIso() {
  return new Date().toISOString();
}

function hashString(text) {
  // FNV-1a (32-bit): stable, dependency-free dedupe key.
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

export function serializeDetail(detail) {
  if (detail == null) return null;
  if (typeof detail === 'string') return detail.slice(0, MAX_DETAIL_CHARS);
  const seen = new WeakSet();
  const replacer = (key, value) => {
    if (value instanceof Error) {
      return { name: value.name, message: value.message, stack: value.stack || null };
    }
    if (typeof value === 'function') return `[function ${value.name || 'anonymous'}]`;
    if (value && typeof value === 'object') {
      if (seen.has(value)) return '[circular]';
      seen.add(value);
    }
    if (typeof value === 'bigint') return `${value}n`;
    return value;
  };
  try {
    const text = JSON.stringify(detail, replacer, 2);
    if (text === undefined) return String(detail).slice(0, MAX_DETAIL_CHARS);
    return text.length > MAX_DETAIL_CHARS
      ? `${text.slice(0, MAX_DETAIL_CHARS)}\n… detail truncated …`
      : text;
  } catch {
    try { return String(detail).slice(0, MAX_DETAIL_CHARS); } catch { return null; }
  }
}

function formatArg(arg) {
  if (arg instanceof Error) return arg.stack || arg.message || String(arg);
  if (typeof arg === 'string') return arg;
  const text = serializeDetail(arg);
  return text == null ? String(arg) : text;
}

function errorStack(err) {
  if (err instanceof Error) return err.stack || null;
  if (err && typeof err === 'object' && typeof err.stack === 'string') return err.stack;
  return null;
}

function currentRoute() {
  try { return globalThis.location?.pathname || null; } catch { return null; }
}

function currentUserAgent() {
  try { return globalThis.navigator?.userAgent || null; } catch { return null; }
}

// ─── IndexedDB persistence (own DB; falls back to memory silently) ──────────
let dbPromise = null;
function db() {
  const idb = globalThis.indexedDB;
  if (!idb) return Promise.reject(new Error('IndexedDB unavailable'));
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = idb.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains(STORE)) d.createObjectStore(STORE, { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }).catch((e) => { dbPromise = null; throw e; });
  }
  return dbPromise;
}

function idbPut(entry) {
  return db().then((d) => new Promise((resolve, reject) => {
    const tx = d.transaction(STORE, 'readwrite');
    const req = tx.objectStore(STORE).put(entry);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  })).catch(() => null);
}

function idbClear() {
  return db().then((d) => new Promise((resolve, reject) => {
    const tx = d.transaction(STORE, 'readwrite');
    const req = tx.objectStore(STORE).clear();
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  })).catch(() => null);
}

function idbGetAll() {
  return db().then((d) => new Promise((resolve, reject) => {
    const tx = d.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).getAll();
    req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
    req.onerror = () => reject(req.error);
  })).catch(() => []);
}

function enforceCap() {
  if (entries.length > MAX_ERROR_ENTRIES) {
    entries = entries.slice(entries.length - MAX_ERROR_ENTRIES);
  }
}

function notify() {
  const snapshot = getEntries();
  for (const fn of listeners) {
    try { fn(snapshot); } catch { /* a bad listener must not break capture */ }
  }
  try {
    if (globalThis.window) globalThis.window.__openhwErrorReports = entries;
  } catch { /* ignore */ }
}

/** Load persisted entries (idempotent). Resolves with the entry list. */
export function loadEntries() {
  if (!loadPromise) {
    loadPromise = idbGetAll().then((persisted) => {
      if (persisted.length) {
        const byId = new Map(entries.map((e) => [e.id, e]));
        for (const e of persisted) if (e && e.id && !byId.has(e.id)) entries.push(e);
        entries.sort((a, b) => (a.time || 0) - (b.time || 0));
        enforceCap();
        notify();
      }
      return getEntries();
    }).catch(() => getEntries());
  }
  return loadPromise;
}

export function getEntries() {
  return [...entries];
}

export function subscribeErrorReports(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function normalizeSource(source) {
  return ERROR_SOURCES.includes(source) ? source : 'runtime-js';
}

/**
 * Record one error/warning. Returns the (possibly deduped) entry.
 * Dedupe: same source+message+detail hash increments `count` and
 * `lastSeen` instead of appending a duplicate row.
 */
export function captureError(input = {}) {
  if (capturing) return null;
  capturing = true;
  try {
    const source = normalizeSource(input.source);
    const severity = ['error', 'warn', 'warning', 'info'].includes(input.severity)
      ? (input.severity === 'warning' ? 'warn' : input.severity)
      : 'error';
    const detailArg = input.detail !== undefined ? input.detail : null;
    const detail = serializeDetail(detailArg);
    const stack = (typeof input.stack === 'string' && input.stack) || errorStack(detailArg)
      || errorStack(input.error) || null;
    let message = String(input.message ?? (input.error instanceof Error ? input.error.message : '') ?? '').trim();
    if (!message && detailArg instanceof Error) message = detailArg.message || String(detailArg);
    if (!message) message = 'Unknown error';
    const hash = hashString(`${source}\n${message}\n${detail || ''}`);
    const time = Date.now();
    const iso = nowIso();

    const existing = entries.find((e) => e.hash === hash);
    if (existing) {
      existing.count = (existing.count || 1) + 1;
      existing.lastSeen = iso;
      existing.time = time;
      if (stack && !existing.stack) existing.stack = stack;
      idbPut(existing);
      notify();
      return existing;
    }

    idCounter += 1;
    const entry = {
      id: `${time.toString(36)}-${idCounter.toString(36)}-${hash}`,
      hash,
      source,
      severity,
      message,
      detail,
      stack,
      board: input.board ?? null,
      fqbn: input.fqbn ?? null,
      timestamp: iso,
      time,
      firstSeen: iso,
      lastSeen: iso,
      count: 1,
      userAgent: input.userAgent ?? currentUserAgent(),
      route: input.route ?? currentRoute(),
    };
    entries.push(entry);
    enforceCap();
    idbPut(entry);
    notify();
    if (entry.severity === 'error') {
      try {
        globalThis.dispatchEvent?.(new CustomEvent('openhw:error-captured', {
          detail: { id: entry.id, source: entry.source, message: entry.message },
        }));
      } catch { /* ignore */ }
    }
    return entry;
  } catch {
    return null;
  } finally {
    capturing = false;
  }
}

export function captureCompileResult(result) {
  if (!result || typeof result !== 'object') return null;
  const fallback = result.compilerFallback || null;
  if (fallback && (fallback.code || fallback.reason)) {
    // Normalized detail ({code, reason} only) so the compiler-fallback
    // event, the console line and this side-channel read dedupe together.
    return captureError({
      source: 'browser-compile',
      severity: 'warn',
      message: `${fallback.code || 'E_BROWSER'}: ${fallback.reason || 'in-browser compile unavailable'}`,
      detail: { code: fallback.code || null, reason: fallback.reason || null },
      board: result.boardId ?? null,
      fqbn: result.fqbn ?? null,
    });
  }
  if (result.success === true) {
    // Info-level lifecycle record: captures that a compile ran, via which
    // compiler, and how long — so a report shows the full session story,
    // not only failures. Deduped by (fqbn, compileSource, artifactType).
    return captureError({
      source: result.compileSource === 'browser' ? 'browser-compile' : 'backend-compile',
      severity: 'info',
      message: `compile ok: ${result.fqbn || 'unknown'} via ${result.compileSource || 'backend'}${result.artifactType ? ` (${result.artifactType})` : ''}${result.totalMs != null ? ` in ${result.totalMs}ms` : ''}`,
      detail: { success: true, totalMs: result.totalMs ?? null, artifactType: result.artifactType ?? null },
      board: result.boardId ?? null,
      fqbn: result.fqbn ?? null,
    });
  }
  if (result.success === false) {
    const code = result.errorCode || result.compilerFallback?.code || null;
    return captureError({
      source: code && String(code).startsWith('E_BROWSER') ? 'browser-compile' : 'backend-compile',
      severity: 'error',
      message: String(result.error || result.errorMessage || code || 'Compile failed'),
      detail: {
        errorCode: code,
        browserCompile: result.browserCompile ?? null,
        diagnostics: result.diagnostics ?? null,
      },
      board: result.boardId ?? null,
      fqbn: result.fqbn ?? null,
    });
  }
  return null;
}

function classifyConsole(text, severity) {
  if (/\[BackendCompile\]/.test(text)) return 'backend-compile';
  if (/\[Compile\]|E_BROWSER/.test(text)) return 'browser-compile';
  if (/\[validation\]/i.test(text)) return 'validation';
  if (/\[worker\]/i.test(text)) return 'worker';
  return severity === 'error' ? 'runtime-js' : 'runtime-js';
}

function summarizeSteps(errish) {
  const steps = errish?.steps || errish?.cause?.steps || errish?.browserCompile?.steps || null;
  if (!Array.isArray(steps) || !steps.length) return null;
  return steps.map((s) => ({
    name: s.name ?? null,
    tool: s.tool ?? null,
    exit: s.exit ?? null,
    ms: s.ms ?? null,
    fatal: !!s.fatal,
  }));
}

/** Summarize a compile error for report detail (steps + diagnostics when present). */
export function summarizeCompileError(error) {
  if (!error || typeof error !== 'object') return null;
  const cause = error.cause && typeof error.cause === 'object' ? error.cause : null;
  return {
    name: error.name ?? null,
    code: error.code ?? cause?.code ?? null,
    message: error.message ?? null,
    causeMessage: cause?.message ?? null,
    steps: summarizeSteps(error),
    diagnostics: error.diagnostics ?? cause?.diagnostics ?? null,
    browserCompile: error.browserCompile
      ? {
          family: error.browserCompile.family ?? null,
          steps: summarizeSteps({ steps: error.browserCompile.steps }),
        }
      : null,
  };
}

// ─── Exports ────────────────────────────────────────────────────────────────
export function buildExportJson(list = entries, generatedAt = nowIso()) {
  return {
    generatedAt,
    environment: {
      userAgent: currentUserAgent(),
      routes: [...new Set(list.map((e) => e.route).filter(Boolean))],
      entryCount: list.length,
    },
    entries: list,
  };
}

export function formatEntriesAsText(list = entries, generatedAt = nowIso()) {
  const bySource = {};
  for (const e of list) bySource[e.source] = (bySource[e.source] || 0) + 1;
  const sourceSummary = Object.entries(bySource).map(([s, n]) => `${s}: ${n}`).join(', ') || '(none)';
  const lines = [
    'OpenHW Error Report',
    '='.repeat(72),
    `Generated: ${generatedAt}`,
    `Entries: ${list.length}`,
    `Sources: ${sourceSummary}`,
    `User agent: ${currentUserAgent() || 'unknown'}`,
    `Routes: ${[...new Set(list.map((e) => e.route).filter(Boolean))].join(', ') || currentRoute() || 'unknown'}`,
    '',
    'Entries are newest-last. "xN" means the same source+message+detail was seen N times (deduped).',
    '',
  ];
  list.forEach((e, i) => {
    lines.push('-'.repeat(72));
    lines.push(`[${i + 1}] ${e.timestamp}  ${e.severity}  ${e.source}${e.count > 1 ? `  (x${e.count}, first ${e.firstSeen})` : ''}`);
    lines.push(`Message: ${e.message}`);
    if (e.fqbn) lines.push(`FQBN: ${e.fqbn}`);
    if (e.board) lines.push(`Board: ${e.board}`);
    if (e.route) lines.push(`Route: ${e.route}`);
    if (e.detail) lines.push(`Detail:\n${e.detail}`);
    if (e.stack) lines.push(`Stack:\n${e.stack}`);
  });
  lines.push('-'.repeat(72));
  lines.push(`End of report (${list.length} entries). Tell the developer/AI: attach this file, or open /report and use Download .json for structured data.`);
  return `${lines.join('\n')}\n`;
}

export const formatReportText = formatEntriesAsText;
export const exportReportText = formatEntriesAsText;
export const exportReportJson = (list = entries, generatedAt) =>
  JSON.stringify(buildExportJson(list, generatedAt), null, 2);

export async function clearErrorReports() {
  entries = [];
  await idbClear();
  notify();
}

// ─── Global wiring ──────────────────────────────────────────────────────────
export function installErrorCollector() {
  if (installed) return () => uninstallErrorCollector();
  installed = true;
  const win = globalThis.window || globalThis;
  const off = (target, type, fn) => {
    try { target.addEventListener?.(type, fn); } catch { return; }
    uninstallers.push(() => { try { target.removeEventListener?.(type, fn); } catch { /* ignore */ } });
  };

  loadEntries();

  const onError = (event) => {
    const err = event?.error || null;
    const message = String(event?.message || err?.message || 'Uncaught error');
    captureError({
      source: 'runtime-js',
      severity: 'error',
      message,
      detail: err ? { name: err.name ?? null, message: err.message ?? null, filename: event.filename ?? null, lineno: event.lineno ?? null, colno: event.colno ?? null } : { filename: event?.filename ?? null },
      stack: errorStack(err),
      error: err,
    });
  };
  off(win, 'error', onError);

  const onRejection = (event) => {
    const reason = event?.reason;
    captureError({
      source: 'runtime-js',
      severity: 'error',
      message: reason instanceof Error ? (reason.message || String(reason)) : formatArg(reason),
      detail: reason instanceof Error ? { name: reason.name ?? null } : reason,
      stack: errorStack(reason),
      error: reason instanceof Error ? reason : null,
    });
  };
  off(win, 'unhandledrejection', onRejection);

  const onFallback = (event) => {
    const d = event?.detail || {};
    captureError({
      source: 'browser-compile',
      severity: 'warn',
      message: `${d.code || 'E_BROWSER'}: ${d.reason || 'in-browser compile unavailable — fell back to backend'}`,
      detail: { code: d.code || null, reason: d.reason || null },
      fqbn: d.fqbn ?? null,
      board: d.board ?? null,
    });
  };
  off(win, 'openhw:compiler-fallback', onFallback);

  // Console wrapping: preserve originals, capture warn/error/info.
  // info is deduped+capped like the rest, so a chatty session stays bounded.
  const cons = globalThis.console;
  if (cons && !cons.__openhwWrapped) {
    const origWarn = cons.warn?.bind(cons);
    const origError = cons.error?.bind(cons);
    const origInfo = cons.info?.bind(cons);
    const wrap = (level, original) => (...args) => {
      try {
        const text = args.map(formatArg).join(' ');
        if (text && !/openhw-error-report/i.test(text)) {
          captureError({
            source: classifyConsole(text, level),
            severity: level === 'error' ? 'error' : level === 'info' ? 'info' : 'warn',
            message: text.slice(0, 2000),
            detail: args.length > 1 ? args : (args[0] instanceof Error ? null : args[0] ?? null),
            stack: args.map(errorStack).find(Boolean) || null,
          });
        }
      } catch { /* never break the caller's console call */ }
      if (original) return original(...args);
      return undefined;
    };
    if (origWarn) cons.warn = wrap('warn', origWarn);
    if (origError) cons.error = wrap('error', origError);
    if (origInfo) cons.info = wrap('info', origInfo);
    try { cons.__openhwWrapped = true; } catch { /* frozen console: flag best-effort */ }
    if (origWarn || origError || origInfo) {
      uninstallers.push(() => {
        if (origWarn) cons.warn = origWarn;
        if (origError) cons.error = origError;
        if (origInfo) cons.info = origInfo;
        try { delete cons.__openhwWrapped; } catch { /* ignore */ }
      });
    }
  }

  // Poll the compile side-channel (genericBoardCompile writes
  // window.__openhwLastCompileResult on completion).
  let lastFinishedAt = null;
  try {
    const initial = win.__openhwLastCompileResult?.finishedAt;
    if (initial != null) lastFinishedAt = initial;
  } catch { /* ignore */ }
  const timer = setInterval(() => {
    try {
      const r = win.__openhwLastCompileResult;
      if (r && r.finishedAt != null && r.finishedAt !== lastFinishedAt) {
        lastFinishedAt = r.finishedAt;
        captureCompileResult(r);
      }
    } catch { /* ignore */ }
  }, 500);
  if (timer && typeof timer.unref === 'function') timer.unref();
  uninstallers.push(() => clearInterval(timer));

  try {
    win.__openhwErrorReport = { captureError, getEntries, loadEntries, clearErrorReports, captureCompileResult };
    win.__openhwErrorReports = entries;
  } catch { /* ignore */ }
  return () => uninstallErrorCollector();
}

export function uninstallErrorCollector() {
  for (const fn of uninstallers) { try { fn(); } catch { /* ignore */ } }
  uninstallers = [];
  installed = false;
}

/** Test hook: reset module state (not for production use). */
export function __resetErrorReportForTests() {
  uninstallErrorCollector();
  entries = [];
  listeners.clear();
  loadPromise = null;
  dbPromise = null;
  idCounter = 0;
}
