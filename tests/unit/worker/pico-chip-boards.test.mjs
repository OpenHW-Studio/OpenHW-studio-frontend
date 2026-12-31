import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'vitest';
import { matchBoardFamily, boardHasCapability, boardHasLimit } from '../../../src/worker/boards-registry.ts';
import { PicoRunner, parsePicoPsramMb, picoSecureBootRequest, picoSecureBootStatusLabel } from '../../../src/worker/runners/pico-runner.ts';
import { COMPONENT_PINS } from '../../../src/worker/registries/component-registry.ts';
import { normalizeBoardKind, resolveBoardFqbnForComponent, isProgrammableBoardType as pageIsProgrammable } from '../../../src/pages/simulationpage/utils/hardwareUtils.js';
import { isProgrammableBoardType as workerIsProgrammable, getUartPinCandidates } from '../../../src/worker/protocol-routing.js';
import { BOARD_FQBN, BOARD_DISPLAY_NAME } from '../../../src/pages/simulationpage/constants/simulatorConstants.js';

// Pico chip-variant board definitions (engine `_picoemu_set_chip` ids:
// 0=rp2040, 1=rp2350a, 2=rp2350b, 3=rp2354a, 4=rp2354b).
describe('pico chip-variant board definitions', () => {
  test('Pico 2 W is a distinct RP2350A + CYW43 board', () => {
    const fam = matchBoardFamily('openhw-pico-2-w');
    assert.equal(fam.family, 'pico_2_w');
    assert.equal(fam.chip, 1);
    assert.equal(boardHasCapability('openhw-pico-2-w', 'wifi'), true);
    assert.equal(matchBoardFamily('openhw-pico-2').family, 'rp2350');
    assert.equal(matchBoardFamily('openhw-pico-2').chip, 1);
  });

  test('Pico 2 sets rp2350a (1); Pico / Pico W set rp2040 (0)', () => {
    assert.equal(matchBoardFamily('openhw-pico').chip, 0);
    assert.equal(matchBoardFamily('openhw-pico-w').chip, 0);
    assert.equal(boardHasCapability('openhw-pico-w', 'wifi'), true);
    assert.equal(boardHasCapability('openhw-pico', 'wifi'), false);
  });

  test('RP2354B board: chip=4, no radio by default', () => {
    const fam = matchBoardFamily('openhw-pico-2354b');
    assert.equal(fam.family, 'rp2354b');
    assert.equal(fam.chip, 4);
    assert.equal(fam.engine, 'pico-emu');
    assert.equal(fam.runner, 'runners/pico-runner.ts');
    assert.equal(boardHasCapability('openhw-pico-2354b', 'wifi'), false);
    assert.equal(boardHasCapability('openhw-pico-2354b', 'ethernet'), false);
    assert.equal(boardHasCapability('openhw-rp2354b', 'digital-gpio'), true);
    assert.equal(matchBoardFamily('openhw-rp2354b').chip, 4);
  });

  test('RP2354B pin table follows the Pico 2 header layout', () => {
    const pins = COMPONENT_PINS['openhw-pico-2354b'];
    assert.ok(Array.isArray(pins) && pins.length > 0);
    assert.deepEqual(pins, COMPONENT_PINS['openhw-pico-2']);
  });

  test('kind + FQBN resolution for the RP2354B board', () => {
    assert.equal(normalizeBoardKind('openhw-pico-2354b'), 'rp2354b');
    assert.equal(normalizeBoardKind('openhw-rp2354b'), 'rp2354b');
    assert.equal(BOARD_FQBN.rp2354b, 'rp2040:rp2040:rpipico2');
    assert.match(BOARD_DISPLAY_NAME.rp2354b, /RP2354B/);
    const comp = { type: 'openhw-pico-2354b', attrs: {} };
    assert.equal(resolveBoardFqbnForComponent(comp, 'rp2354b'), 'rp2040:rp2040:rpipico2');
    const rv = { type: 'openhw-pico-2354b', attrs: { arch: 'rv32' } };
    assert.equal(resolveBoardFqbnForComponent(rv, 'rp2354b'), 'rp2040:rp2040:rpipico2:arch=riscv');
  });

  test('page/worker programmable-board classification agrees for RP2354B', () => {
    for (const t of ['openhw-pico-2354b', 'openhw-rp2354b', 'clintech-pico']) {
      assert.equal(pageIsProgrammable(t), true, t);
      assert.equal(workerIsProgrammable(t), true, t);
    }
    // RP2354B aliases route to the Pico UART pin table, not the Uno fallback.
    assert.deepEqual(getUartPinCandidates('openhw-rp2354b').tx, ['GP0', 'GPIO0', '0', 'D0', 'TX', 'TX0']);
  });
});

// PSRAM (`_picoemu_psram_set_size`, FEATURES 'QSPI devices') + secure boot
// (`_picoemu_set_secure_boot(enabled, otp_hex)`, FEATURES 'Security
// blocks'; CLI `-psram <MB>` / `-secure-boot` / `-otp-pubkey-hash <hex64>`).
describe('pico PSRAM + secure-boot wiring', () => {
  test('parsePicoPsramMb: MB parsing, absent/off = 0, 16 MiB clamp', () => {
    assert.equal(parsePicoPsramMb(undefined), 0);
    assert.equal(parsePicoPsramMb(''), 0);
    assert.equal(parsePicoPsramMb('0'), 0);
    assert.equal(parsePicoPsramMb('disabled'), 0);
    assert.equal(parsePicoPsramMb('none'), 0);
    assert.equal(parsePicoPsramMb('2'), 2);
    assert.equal(parsePicoPsramMb('4MB'), 4);
    assert.equal(parsePicoPsramMb(8), 8);
    assert.equal(parsePicoPsramMb('16'), 16);
    assert.equal(parsePicoPsramMb('99'), 16);
    assert.equal(parsePicoPsramMb('abc'), 0);
  });

  test('picoSecureBootRequest: default OFF; valid hash enables (CLI parity)', () => {
    assert.deepEqual(picoSecureBootRequest(undefined, undefined), { enabled: false, otpHex: null });
    assert.deepEqual(picoSecureBootRequest('0', ''), { enabled: false, otpHex: null });
    assert.deepEqual(picoSecureBootRequest('false', ''), { enabled: false, otpHex: null });
    assert.deepEqual(picoSecureBootRequest('1', ''), { enabled: true, otpHex: null });
    assert.deepEqual(picoSecureBootRequest('true', ''), { enabled: true, otpHex: null });
    const hash = 'ab'.repeat(32);
    assert.deepEqual(picoSecureBootRequest('1', hash), { enabled: true, otpHex: hash });
    // CLI: -otp-pubkey-hash alone enables secure boot.
    assert.deepEqual(picoSecureBootRequest('', hash), { enabled: true, otpHex: hash });
    // Invalid hash text: dropped (NULL binding), toggle still honors secureBoot=1.
    assert.deepEqual(picoSecureBootRequest('1', 'xyz'), { enabled: true, otpHex: null });
    assert.deepEqual(picoSecureBootRequest('', 'xyz'), { enabled: false, otpHex: null });
  });

  test('runner applies PSRAM/secure-boot only when attrs resolve, with mock engine', () => {
    const calls = [];
    const heap = new Uint8Array(256);
    const mock = {
      HEAPU8: heap,
      _malloc: (n) => { calls.push(['malloc', n]); return 16; },
      _free: () => {},
      _picoemu_psram_set_size: (mb) => calls.push(['psram', mb]),
      _picoemu_set_secure_boot: (enabled, ptr) => {
        let s = '';
        if (ptr) { for (let i = ptr; heap[i] !== 0; i++) s += String.fromCharCode(heap[i]); }
        calls.push(['secureBoot', enabled, ptr ? s : null]);
      },
    };
    const r = Object.create(PicoRunner.prototype);
    r.mod = mock;
    r.boardId = 'b1';
    r.psramOpt = '';
    r.secureBootOpt = '';
    r.secureBootOtpOpt = '';
    const hash = 'cd'.repeat(32);
    r.compAttrById = new Map([['b1', { psram: '4', secureBoot: '1', secureBootOtpPubkeyHash: hash }]]);
    r.applyPicoPsram();
    r.applyPicoSecureBoot();
    assert.deepEqual(calls.filter((c) => c[0] === 'psram'), [['psram', 4]]);
    assert.deepEqual(calls.filter((c) => c[0] === 'secureBoot'), [['secureBoot', 1, hash]]);

    // Absent attrs / explicit 0+false: engine defaults preserved, no calls.
    calls.length = 0;
    r.compAttrById = new Map([['b1', {}]]);
    r.applyPicoPsram();
    r.applyPicoSecureBoot();
    assert.deepEqual(calls, []);
    r.compAttrById = new Map([['b1', { psram: '0', secureBoot: 'false' }]]);
    r.applyPicoPsram();
    r.applyPicoSecureBoot();
    assert.deepEqual(calls, []);

    // Secure boot on without hash: NULL OTP pointer (0), signature-only gate.
    r.compAttrById = new Map([['b1', { secureBoot: 'true' }]]);
    r.applyPicoSecureBoot();
    assert.deepEqual(calls, [['secureBoot', 1, null]]);
  });

  test('both _picoemu_init sites apply PSRAM + secure boot before any load', () => {
    // jsdom makes import.meta.url an http: URL; vitest cwd is the repo root.
    const src = readFileSync(join(process.cwd(), 'src/worker/runners/pico-runner.ts'), 'utf8');
    const sites = [...src.matchAll(/_picoemu_init\(self\.arch\)/g)];
    assert.equal(sites.length, 2);
    for (const m of sites) {
      const after = src.slice(m.index, m.index + 220);
      assert.match(after, /applyPicoChip\(\)/);
      assert.match(after, /applyPicoPsram\(\)/);
      assert.match(after, /applyPicoSecureBoot\(\)/);
    }
    // The normal-path applies precede loadImage/bootMicroPython.
    const firstApply = src.indexOf('self.applyPicoSecureBoot()');
    assert.ok(firstApply > 0 && firstApply < src.indexOf('self.loadImage(u8)'));
  });

  test('registry documents the opt-in limits on RP2354B / RP2350', () => {
    assert.equal(boardHasLimit('openhw-pico-2354b', 'psram-opt-in'), true);
    assert.equal(boardHasLimit('openhw-pico-2354b', 'secure-boot-opt-in'), true);
    assert.equal(boardHasLimit('openhw-pico-2', 'secure-boot-opt-in'), true);
    assert.equal(boardHasLimit('openhw-pico', 'secure-boot-opt-in'), false);
  });
});

// `_picoemu_secure_boot_status` → secureboot_last_status codes
// (secureboot.h): SB_OK=0 verified, SB_NONE=1 unsigned/nothing signed,
// SB_FAIL=-1 verification failed. The gate refuses (load returns -1) on
// SB_FAIL, or SB_NONE with an OTP hash configured.
describe('pico secure-boot status surfacing', () => {
  test('label mapping: off ignores raw code; refused variants distinguished', () => {
    // sb_last initializes to SB_OK(0) and is untouched while disabled:
    // a raw 0 with secure boot off must never read as "verified".
    assert.deepEqual(picoSecureBootStatusLabel(false, 0, 1), { label: 'off', refused: false });
    assert.deepEqual(picoSecureBootStatusLabel(true, 0, 1), { label: 'verified', refused: false });
    assert.deepEqual(picoSecureBootStatusLabel(true, 1, 1), { label: 'unsigned', refused: false });
    assert.deepEqual(picoSecureBootStatusLabel(true, 1, -1), { label: 'refused-unsigned', refused: true });
    assert.deepEqual(picoSecureBootStatusLabel(true, -1, -1), { label: 'failed', refused: true });
    assert.deepEqual(picoSecureBootStatusLabel(true, null, -1), { label: 'refused', refused: true });
    assert.deepEqual(picoSecureBootStatusLabel(true, null, 1), { label: 'unknown', refused: false });
  });

  function mockRunner(loadRet, sbCode, { hasStatus = true } = {}) {
    const order = [];
    const states = [];
    const uf2 = new Uint8Array(512);
    uf2.set([0x55, 0x46, 0x32, 0x0a]); // 'UF2\n' magic → load_uf2 path
    const mock = {
      HEAPU8: new Uint8Array(1024),
      _malloc: () => 0,
      _free: () => {},
      _picoemu_load_uf2: () => { order.push('load'); return loadRet; },
      _picoemu_load_elf: () => { order.push('load-elf'); return loadRet; },
      _picoemu_reset: () => { order.push('reset'); },
    };
    if (hasStatus) mock._picoemu_secure_boot_status = () => { order.push('status'); return sbCode; };
    const r = Object.create(PicoRunner.prototype);
    r.mod = mock;
    r.boardId = 'b1';
    r.secureBootLastPublished = '';
    r.instances = new Map([['b1', { setState: (s) => states.push(s) }]]);
    return { r, uf2, order, states };
  }

  function withMutedWarn(fn) {
    const warns = [];
    const orig = console.warn;
    console.warn = (...a) => warns.push(a.join(' '));
    try { return { result: fn(), warns }; } finally { console.warn = orig; }
  }

  test('status read AFTER load; refused load surfaces failure state + warning', () => {
    const { r, uf2, order, states } = mockRunner(-1, -1);
    r.secureBootActive = true;
    const { warns } = withMutedWarn(() => r.loadImage(uf2));
    assert.ok(order.indexOf('load') >= 0 && order.indexOf('status') > order.indexOf('load'), order.join(','));
    assert.deepEqual(states, [{ secureBootStatus: 'failed', secureBootStatusCode: -1, secureBootRefused: true }]);
    assert.ok(warns.some((w) => /REFUSED/.test(w)), warns.join(';'));
  });

  test('OTP-bound unsigned refusal (SB_NONE + load -1) surfaces refused-unsigned', () => {
    const { r, uf2, states } = mockRunner(-1, 1);
    r.secureBootActive = true;
    withMutedWarn(() => r.loadImage(uf2));
    assert.deepEqual(states, [{ secureBootStatus: 'refused-unsigned', secureBootStatusCode: 1, secureBootRefused: true }]);
  });

  test('verified/unsigned loads publish non-refused state', () => {
    for (const [code, label] of [[0, 'verified'], [1, 'unsigned']]) {
      const { r, uf2, states } = mockRunner(1, code);
      r.secureBootActive = true;
      r.loadImage(uf2);
      assert.deepEqual(states, [{ secureBootStatus: label, secureBootStatusCode: code, secureBootRefused: false }]);
    }
  });

  test('secure boot off: status getter NOT read, label off', () => {
    const { r, uf2, states, order } = mockRunner(1, 0);
    r.secureBootActive = false;
    r.loadImage(uf2);
    assert.ok(!order.includes('status'), order.join(','));
    assert.deepEqual(states, [{ secureBootStatus: 'off', secureBootStatusCode: null, secureBootRefused: false }]);
  });

  test('older engine without status export: refused still surfaces', () => {
    const { r, uf2, states } = mockRunner(-1, null, { hasStatus: false });
    r.secureBootActive = true;
    withMutedWarn(() => r.loadImage(uf2));
    assert.deepEqual(states, [{ secureBootStatus: 'refused', secureBootStatusCode: null, secureBootRefused: true }]);
  });
});
