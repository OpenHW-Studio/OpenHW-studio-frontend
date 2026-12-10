/**
 * Guards dynamically-loaded component code against blocked browser APIs.
 * Extracted verbatim from SimulatorPage.jsx module scope (previously a
 * file-local function). Single canonical home — SimulatorPage.jsx and
 * useBackendComponentSync.js both import from here.
 *
 * NOTE: this is a speedbump, not a sandbox — the real fix is executing
 * dynamic components in a Worker/iframe. Hardening (2026-12-10 audit):
 * bare `fetch`/`eval`/`Function` references (aliasing bypasses like
 * `const f = globalThis.fetch`), `.constructor` escapes, dynamic
 * `import(`, `__proto__`/`getPrototypeOf`, string-concat folding
 * (`'loc'+'alStorage'`), \u/\x escape decoding in literals, and banned
 * names hidden in bracket notation (`window['fetch']`).
 */

// NOTE: callers scan Babel-TRANSPILED output, whose helpers legitimately
// contain the `function` keyword and `_inherits`/`_typeof` machinery
// (`Object.getPrototypeOf`, `t.__proto__`, `o.constructor === Symbol`,
// `_getPrototypeOf(t).constructor`). Bare case-insensitive `Function`,
// `.constructor`, `getPrototypeOf` and `__proto__` therefore false-positive
// on every class/arrow module — they are NOT scanned here (the bracket-
// notation check below still blocks those names smuggled as strings).
// Bare `Function` (the global constructor) is checked case-SENSITIVELY so
// the `function` keyword stays allowed.
const UNSAFE_DYNAMIC_CODE_PATTERN =
  /\b(?:importScripts|XMLHttpRequest|WebSocket|EventSource|SharedWorker|Worker|navigator\.sendBeacon|document\.cookie|localStorage|sessionStorage|indexedDB|fetch|eval)\b|(?:\bimport\s*\()/i;
const UNSAFE_FUNCTION_CTOR_PATTERN = /\bFunction\b/;
const UNSAFE_NEW_FUNCTION_PATTERN = /\bnew\s+Function\b/;

const BRACKET_STRING_RE = /\[\s*(['"])((?:(?!\1)[^\\]|\\.)*)\1\s*\]/g;
const UNSAFE_BRACKET_NAME_RE =
  /\b(?:importScripts|XMLHttpRequest|WebSocket|EventSource|SharedWorker|Worker|navigator\.sendBeacon|document\.cookie|localStorage|sessionStorage|indexedDB|fetch|eval|Function|constructor|__proto__|getPrototypeOf)\b/i;

function foldGuardObfuscation(code) {
  let folded = String(code || "");
  // Decode \uXXXX / \u{...} / \xXX escapes (guard copy only, never executed).
  folded = folded.replace(/\\u\{([0-9a-fA-F]+)\}|\\u([0-9a-fA-F]{4})|\\x([0-9a-fA-F]{2})/g, (m, cp, u4, x2) => {
    try { return String.fromCodePoint(parseInt(cp || u4 || x2, 16)); } catch { return m; }
  });
  // Merge adjacent string-literal concatenations: 'loc'+'alStorage' -> 'localStorage'
  let prev;
  do {
    prev = folded;
    folded = folded.replace(/(['"])((?:(?!\1)[^\\]|\\.)*)\1\s*\+\s*(['"])((?:(?!\3)[^\\]|\\.)*)\3/g,
      (m, q1, s1, _q2, s2) => `${q1}${s1}${s2}${q1}`);
  } while (folded !== prev);
  return folded;
}

export function assertSafeDynamicModule(code, label) {
  const folded = foldGuardObfuscation(code);
  const cleanCode = folded
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(?:^|[^:])\/\/[^\r\n]*/g, "")
    .replace(/'(?:[^'\\]|\\.)*'/g, "")
    .replace(/"(?:[^"\\]|\\.)*"/g, "")
    .replace(/`(?:[^`\\]|\\.)*`/g, "");
  if (
    UNSAFE_DYNAMIC_CODE_PATTERN.test(cleanCode) ||
    UNSAFE_FUNCTION_CTOR_PATTERN.test(cleanCode) ||
    UNSAFE_NEW_FUNCTION_PATTERN.test(cleanCode)
  ) {
    throw new Error(`${label} uses blocked browser APIs in sandbox mode`);
  }
  // Banned names smuggled as bracket strings: window['fetch'], globalThis['localStorage']
  const bracketContents = [...folded.matchAll(BRACKET_STRING_RE)].map((m) => m[2]).join("\n");
  if (bracketContents && UNSAFE_BRACKET_NAME_RE.test(bracketContents)) {
    throw new Error(`${label} uses blocked browser APIs in sandbox mode`);
  }
}
