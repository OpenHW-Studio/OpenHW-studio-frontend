// @vitest-environment node
import { describe, it, expect } from 'vitest';
import * as fflate from '../../../src/compile/vendor/fflate.js';
import { configureFflate, resolveZipLibrary } from '../../../src/compile/runtime/library-zip.js';

configureFflate(fflate);

function makeZip(architectures) {
  const props = [
    'name=LiquidCrystal I2C',
    'version=1.1.2',
    'author=Frank de Brabander',
    `architectures=${architectures}`,
    '',
  ].join('\n');
  return fflate.zipSync({
    'LiquidCrystal I2C/library.properties': fflate.strToU8(props),
    'LiquidCrystal I2C/LiquidCrystal_I2C.h': fflate.strToU8('#pragma once\n'),
    'LiquidCrystal I2C/LiquidCrystal_I2C.cpp': fflate.strToU8('#include "LiquidCrystal_I2C.h"\n'),
  });
}

async function sha256Hex(bytes) {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function resolve(zipBytes, arch) {
  const hash = await sha256Hex(zipBytes);
  return resolveZipLibrary({
    manifest: `zip:sha256:${hash}`,
    zipBytes,
    ...(arch ? { arch } : {}),
  });
}

describe('resolveZipLibrary architectures handling', () => {
  it('warns instead of refusing when architectures=avr library targets rp2040', async () => {
    // Regression: LiquidCrystal I2C declares `architectures=avr` yet its
    // Wire-only code compiles for RP2040 (arduino-cli/backend behavior).
    const res = await resolve(makeZip('avr'), 'rp2040');
    expect(res.name).toBe('LiquidCrystal I2C');
    expect(res.version).toBe('1.1.2');
    expect(res.archMismatch).toMatchObject({
      code: 'E_ZIP_ARCH_MISMATCH',
      architectures: ['avr'],
      arch: 'rp2040',
    });
  });

  it('reports no mismatch when the target arch is declared', async () => {
    const res = await resolve(makeZip('avr'), 'avr');
    expect(res.archMismatch).toBeNull();
  });

  it('reports no mismatch for wildcard architectures', async () => {
    const res = await resolve(makeZip('*'), 'rp2040');
    expect(res.archMismatch).toBeNull();
  });

  it('reports no mismatch when no arch is requested', async () => {
    const res = await resolve(makeZip('avr'), null);
    expect(res.archMismatch).toBeNull();
  });
});
