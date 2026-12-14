/**
 * compilePreference.js — the one global compiler-choice switch.
 *
 * The F1 menu writes this preference; `simulatorService.compileCode` reads it.
 * It is intentionally global (not a board attr): the user chooses how the next
 * sketch is compiled, and the choice survives reloads.
 */
export const COMPILER_MODES = Object.freeze({
  BACKEND: 'backend',
  BROWSER: 'browser',
});

export const COMPILER_MODE_STORAGE_KEY = 'openhw.compiler.mode';
export const COMPILER_MODE_EVENT = 'openhw:compiler-mode';

/**
 * Cache namespace for the in-browser compiler. Bump whenever a ported
 * runtime/packager change alters the artifact for identical input, so an
 * artifact cached before the fix is never served after it. (r4: `.data`
 * flash-LMA + contiguous UF2 fixes in elf-package.js, ESP32 merged-image
 * header check fix.)
 */
export const BROWSER_COMPILE_CACHE_REVISION = 6;

export function normalizeCompilerMode(value) {
  return value === COMPILER_MODES.BROWSER ? COMPILER_MODES.BROWSER : COMPILER_MODES.BACKEND;
}

export function getCompilerMode() {
  try {
    return normalizeCompilerMode(globalThis.localStorage?.getItem(COMPILER_MODE_STORAGE_KEY));
  } catch {
    return COMPILER_MODES.BACKEND;
  }
}

export function setCompilerMode(mode) {
  const next = normalizeCompilerMode(mode);
  try {
    globalThis.localStorage?.setItem(COMPILER_MODE_STORAGE_KEY, next);
  } catch {
    // Private-mode / blocked storage: the in-memory writer still returns the
    // value it applied, but the preference will not survive a reload.
  }
  try {
    globalThis.dispatchEvent?.(new CustomEvent(COMPILER_MODE_EVENT, { detail: next }));
  } catch {
    // No DOM (unit tests): callers can subscribe through getCompilerMode().
  }
  return next;
}
