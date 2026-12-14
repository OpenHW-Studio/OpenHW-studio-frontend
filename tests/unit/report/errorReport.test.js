import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_ERROR_ENTRIES,
  __resetErrorReportForTests,
  buildExportJson,
  captureCompileResult,
  captureError,
  clearErrorReports,
  formatEntriesAsText,
  getEntries,
  installErrorCollector,
  serializeDetail,
  uninstallErrorCollector,
} from '../../../src/services/errorReport.js';

beforeEach(() => {
  __resetErrorReportForTests();
});

afterEach(() => {
  uninstallErrorCollector();
  __resetErrorReportForTests();
  vi.restoreAllMocks();
});

describe('captureError', () => {
  it('records source/severity/message/detail/board/fqbn with timestamp, stack, userAgent, route', () => {
    const err = new Error('boom detail');
    const entry = captureError({
      source: 'browser-compile',
      severity: 'error',
      message: 'E_BROWSER_COMPILE: missing header',
      detail: { code: 'E_BROWSER_COMPILE', steps: [{ name: 'compile', exit: 1 }] },
      board: 'uno1',
      fqbn: 'arduino:avr:uno',
      stack: err.stack,
    });
    expect(entry).toMatchObject({
      source: 'browser-compile',
      severity: 'error',
      message: 'E_BROWSER_COMPILE: missing header',
      board: 'uno1',
      fqbn: 'arduino:avr:uno',
      count: 1,
    });
    expect(entry.detail).toContain('E_BROWSER_COMPILE');
    expect(entry.stack).toContain('boom detail');
    expect(entry.timestamp).toBeTruthy();
    expect(entry.time).toBeGreaterThan(0);
    expect(entry.route).toBeTruthy();
    expect('userAgent' in entry).toBe(true);
  });

  it('dedupes same source+message+detail (increments count, no new row)', () => {
    const a = captureError({ source: 'runtime-js', message: 'same', detail: { x: 1 } });
    const b = captureError({ source: 'runtime-js', message: 'same', detail: { x: 1 } });
    const c = captureError({ source: 'runtime-js', message: 'same', detail: { x: 2 } });
    expect(b.id).toBe(a.id);
    expect(b.count).toBe(2);
    expect(c.id).not.toBe(a.id);
    expect(getEntries()).toHaveLength(2);
  });

  it('enforces the 300-entry cap, dropping oldest', () => {
    for (let i = 0; i < MAX_ERROR_ENTRIES + 25; i += 1) {
      captureError({ source: 'runtime-js', message: `err-${i}` });
    }
    const list = getEntries();
    expect(list).toHaveLength(MAX_ERROR_ENTRIES);
    expect(list[0].message).toBe('err-25');
    expect(list[list.length - 1].message).toBe(`err-${MAX_ERROR_ENTRIES + 24}`);
  });

  it('normalizes unknown sources to runtime-js and warning severity to warn', () => {
    const e = captureError({ source: 'whatever', severity: 'warning', message: 'm' });
    expect(e.source).toBe('runtime-js');
    expect(e.severity).toBe('warn');
  });

  it('serializes Errors and circular details without throwing', () => {
    const circ = { a: 1 };
    circ.self = circ;
    const e = captureError({ source: 'engine', message: 'circ', detail: circ });
    expect(e.detail).toContain('[circular]');
    expect(serializeDetail(new Error('x'))).toContain('x');
  });

  it('clearErrorReports empties the list', async () => {
    captureError({ source: 'worker', message: 'gone soon' });
    await clearErrorReports();
    expect(getEntries()).toEqual([]);
  });
});

describe('captureCompileResult', () => {
  it('captures compilerFallback as a browser-compile warning', () => {
    const e = captureCompileResult({
      fqbn: 'rp2040:rp2040:rpipico2w',
      boardId: 'p2w1',
      compileSource: 'backend',
      compilerFallback: { code: 'E_BROWSER_UNSUPPORTED_FQBN', reason: 'no pack' },
      finishedAt: Date.now(),
    });
    expect(e).toMatchObject({ source: 'browser-compile', severity: 'warn', fqbn: 'rp2040:rp2040:rpipico2w' });
    expect(e.message).toContain('E_BROWSER_UNSUPPORTED_FQBN');
  });

  it('captures success=false with steps summary and diagnostics', () => {
    const e = captureCompileResult({
      success: false,
      fqbn: 'arduino:avr:uno',
      boardId: 'uno1',
      errorCode: 'E_BROWSER_COMPILE',
      error: 'fatal error: Nope.h: No such file',
      browserCompile: { steps: [{ name: 'compile', exit: 1, fatal: true }] },
      diagnostics: { highlights: ['missing header'] },
      finishedAt: Date.now(),
    });
    expect(e.source).toBe('browser-compile');
    expect(e.detail).toContain('missing header');
  });

  it('records plain successes as info entries', () => {
    const entry = captureCompileResult({ success: true, compileSource: 'browser', fqbn: 'arduino:avr:uno', artifactType: 'hex', totalMs: 42 });
    expect(entry).not.toBeNull();
    expect(entry.severity).toBe('info');
    expect(entry.source).toBe('browser-compile');
    expect(getEntries()).toHaveLength(1);
  });
});

describe('exports', () => {
  it('formats AI-readable text with header env and one block per entry', () => {
    captureError({ source: 'browser-compile', message: 'bad include', detail: { code: 'E1' }, fqbn: 'arduino:avr:uno' });
    captureError({ source: 'runtime-js', message: 'js boom' });
    const text = formatEntriesAsText(getEntries(), '2026-12-09T00:00:00.000Z');
    expect(text).toContain('OpenHW Error Report');
    expect(text).toContain('Generated: 2026-12-09T00:00:00.000Z');
    expect(text).toContain('Entries: 2');
    expect(text).toContain('browser-compile: 1');
    expect(text).toContain('[1]');
    expect(text).toContain('bad include');
    expect(text).toContain('FQBN: arduino:avr:uno');
    expect(text).toContain('js boom');
  });

  it('builds structured JSON export', () => {
    captureError({ source: 'worker', severity: 'warn', message: 'w1' });
    const json = buildExportJson(getEntries(), '2026-12-09T00:00:00.000Z');
    expect(json.generatedAt).toBe('2026-12-09T00:00:00.000Z');
    expect(json.environment.entryCount).toBe(1);
    expect(json.entries[0]).toMatchObject({ source: 'worker', message: 'w1' });
  });
});

describe('installErrorCollector', () => {
  it('captures window error events and console.error (preserving the original)', () => {
    const origError = console.error.bind(console);
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    installErrorCollector();
    // Real throw through the listener path: dispatch an error event like the browser does.
    const err = new Error('real-throw-marker');
    const ev = new Event('error');
    Object.defineProperties(ev, {
      message: { value: err.message },
      error: { value: err },
      filename: { value: 'test.js' },
      lineno: { value: 1 },
      colno: { value: 1 },
    });
    window.dispatchEvent(ev);
    const fromWindow = getEntries().find((e) => e.message.includes('real-throw-marker'));
    expect(fromWindow).toMatchObject({ source: 'runtime-js', severity: 'error' });

    console.error('console-marker-msg');
    expect(spy).toHaveBeenCalledTimes(1); // original preserved and still called
    const fromConsole = getEntries().find((e) => e.message.includes('console-marker-msg'));
    expect(fromConsole?.severity).toBe('error');
    void origError;
  });

  it('captures openhw:compiler-fallback events deduped with compile result', () => {
    installErrorCollector();
    window.dispatchEvent(new CustomEvent('openhw:compiler-fallback', {
      detail: { code: 'E_BROWSER_ASSET', reason: 'HTTP 404' },
    }));
    captureCompileResult({
      compilerFallback: { code: 'E_BROWSER_ASSET', reason: 'HTTP 404' },
      fqbn: 'arduino:avr:uno',
      finishedAt: Date.now(),
    });
    const list = getEntries().filter((e) => e.source === 'browser-compile');
    expect(list).toHaveLength(1);
    expect(list[0].count).toBe(2);
  });

  it('uninstall restores console', () => {
    const before = console.warn;
    installErrorCollector();
    const wrapped = console.warn;
    expect(wrapped).not.toBe(before);
    uninstallErrorCollector();
    expect(console.warn).not.toBe(wrapped);
    // No longer capturing after uninstall.
    console.warn('after-uninstall-marker');
    expect(getEntries().some((e) => e.message.includes('after-uninstall-marker'))).toBe(false);
  });
});
