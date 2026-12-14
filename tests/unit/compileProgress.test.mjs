import { describe, expect, it } from 'vitest';
import { formatCompileProgress } from '../../src/compile/compileProgress.js';

describe('formatCompileProgress', () => {
  it('formats MB download progress with percent', () => {
    const res = formatCompileProgress({
      phase: 'download',
      detail: 'Downloading clang.wasm (24.5 / 80.7 MB)',
      percent: 30,
    });
    expect(res).toEqual({
      label: 'Downloading 24.5 / 80.7 MB…',
      detail: 'Downloading clang.wasm (24.5 / 80.7 MB)',
      percent: 30,
    });
  });

  it('formats MiB download progress and clamps percent', () => {
    const res = formatCompileProgress({
      phase: 'fetch',
      detail: 'Downloading core pack 5.0 / 20.0 MiB',
      percent: 25.4,
    });
    expect(res).toEqual({
      label: 'Downloading 5.0 / 20.0 MiB…',
      detail: 'Downloading core pack 5.0 / 20.0 MiB',
      percent: 25,
    });
  });

  it('handles unpack phase with detail and percent', () => {
    const res = formatCompileProgress({
      phase: 'unpack',
      detail: 'Unpacking esp32-s3 core pack...',
      percent: 65,
    });
    expect(res).toEqual({
      label: 'Unpacking…',
      detail: 'Unpacking esp32-s3 core pack...',
      percent: 65,
    });
  });

  it('handles step (compile/link) and done phases', () => {
    expect(formatCompileProgress({ phase: 'step', detail: 'Compiling sketch.ino', percent: 50 })).toEqual({
      label: 'Compiling…',
      detail: 'Compiling sketch.ino',
      percent: 50,
    });
    expect(formatCompileProgress({ phase: 'step', detail: 'Running lld', percent: 90 })).toEqual({
      label: 'Linking…',
      detail: 'Running lld',
      percent: 90,
    });
    expect(formatCompileProgress({ phase: 'done' })).toEqual({
      label: 'Finalizing…',
      detail: 'Finalizing build…',
      percent: 100,
    });
  });

  it('returns null for falsy events', () => {
    expect(formatCompileProgress(null)).toBeNull();
    expect(formatCompileProgress(undefined)).toBeNull();
  });
});
