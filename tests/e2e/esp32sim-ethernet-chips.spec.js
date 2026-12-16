import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// IDF Ethernet basic-example FIXEDBIN cells (classic ESP32 EMAC + ESP32-P4
// GMAC). Fixtures committed at FE md 67054f10 (NOTICE
// public/firmware/esp32-eth-NOTICE.txt; engine evidence
// docs/evidence/eth-fixtures/README.md): pristine IDF v5.5.4
// examples/ethernet/basic built with LAN87xx PHY config only — the
// engine PHY model presents LAN8720A IDs, so the example-default IP101
// driver would reject it. Guest log tokens (exact, from
// ~/esp-idf-v5.5.4/examples/ethernet/basic/main/ethernet_example_main.c
// TAG=eth_example): "Ethernet Link Up", "Ethernet HW Addr %02x:...",
// "Ethernet Got IP Address", "ETHIP:<ip>" / "ETHMASK:<ip>" /
// "ETHGW:<ip>". DHCP is served by the unified gateway (:5030) behind
// the runner ethernet relay — the native CLI has no relay flag, so IP
// completion is an FE-lane proof (same circuit as esp32-virt-eth.spec:
// board attrs gateway:1 + gatewayUrl + room + eth:1; startGateway in
// esp32sc-runner.ts drives esp32sim_ethernet_relay(1) and, for eth:1
// boards / classic silicon, esp32sim_ethernet_phy_link up).
//
// Env: ETH_ONLY=classic|p4|cam (default: classic+p4; cam is the same
// classic silicon under the ai-thinker-cam preset, run separately).
//
// P4 runner selection (fixed in esp32sc-runner.ts): the P4 fixture is
// built for rev>=3.1 / ECO5 (min_chip_rev_full=301; the rev<3 model
// refuses its kind-5 load under the ECO0 ROM, and the ECO0 ROM faults
// Guru 0x19 on it — engine evidence eth-p4-rev0rom-boot.stdout.txt).
// Board attr p4Board:'rev3' (mirroring s31Board/camBoard) selects
// board arg 'esp32p4-rev3' + the rev300 ECO5 ROM
// (public/firmware/esp32p4_rev300_rom.elf, esp-rom-elfs 20260528,
// sha256 90e723f7...abc3a97); absent attr keeps the rev<3 model + rev0
// ROM the rev0 hello fixtures need. startGateway no longer gates the
// ethernet relay/phy_link on esp32sim_wifi success when eth:1 is set
// (P4 has no radio: wifi rc=1 expected). Engine probed ready:
// bridge factory 'esp32p4-rev3' constructs @360MHz, relay rc=0,
// phy_link rc=0. Wrapped default (no p4Board) is proven unchanged by
// the esp32sim-chips.spec.js rev0 P4 hello cell.

const ONLY = process.env.ETH_ONLY || '';
const PINNED_WASM_SHA256 = '696796cd69a0bf609516efe0b588d7f7c87971a469942856533c39132780434d'; // == esp32sim-chips.spec.js PINNED (repin-21)
const CLASSIC_FIXTURE_SHA = 'ada122f513d7143cde88e751c214203901b5d197e1f157db5bc53d50cc1fca33';
const P4_FIXTURE_SHA = '480b9cd5fcd157d91a0df17c335593577e90e491a852d547a7906a4bab31ac77';
const P4_REV300_SHA = '90e723f71fe4701adee7e40bfab6971d8ecf5e356f4d5a81e77743248abc3a97';
const REV300_PATH = path.join(process.cwd(), 'public/firmware/esp32p4_rev300_rom.elf');

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function rev300Bytes() {
  if (!fs.existsSync(REV300_PATH)) return null;
  const buf = fs.readFileSync(REV300_PATH);
  if (sha256(buf) !== P4_REV300_SHA) return null;
  return buf;
}

async function setupPage(page) {
  page.on('pageerror', (e) => console.log('ETH_PAGEERROR:', String(e.message || e).slice(0, 300)));
  page.on('console', (m) => {
    const t = m.text();
    if (/Esp32ScRunner\] (ethernet|gateway)/.test(t)) console.log('ETH_WORKER:', t.slice(0, 300));
  });
  await page.route('**/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/compile')) return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });
  await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
  await page.waitForTimeout(3000);
}

async function probeServed(page, fixtureUrl) {
  return page.evaluate(async ({ wasmUrl, fixtureUrl: fx }) => {
    const digestOf = async (url) => {
      const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
      const d = await crypto.subtle.digest('SHA-256', bytes);
      return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('');
    };
    const wasmSha = await digestOf(wasmUrl);
    const fixtureSha = await digestOf(fx);
    const bytes = new Uint8Array(await (await fetch(wasmUrl)).arrayBuffer());
    const { instance } = await WebAssembly.instantiate(bytes, {
      env: { host_jit_compile: () => 0, host_jit_release: () => {}, host_log: () => {} },
    });
    const w = instance.exports;
    const has = (n) => typeof w[n] === 'function';
    return {
      wasmVersion: w.esp32sim_wasm_version ? Number(w.esp32sim_wasm_version()) : null,
      wasmSha, fixtureSha,
      relay: has('esp32sim_ethernet_relay') && has('esp32sim_ethernet_take')
        && has('esp32sim_ethernet_ptr') && has('esp32sim_ethernet_len') && has('esp32sim_ethernet_receive'),
      phyLink: has('esp32sim_ethernet_phy_link'),
    };
  }, { wasmUrl: '/wasm/esp32sim-bridge.wasm', fixtureUrl });
}

async function bootEth(page, { type, fixture, room, mac, extraAttrs = {}, forMs = 150000 }) {
  const setup = await page.evaluate((cfg) => window.OpenHWE2E.setupCircuit(cfg), {
    components: [{
      id: 'board1', type, x: 100, y: 100,
      attrs: {
        gateway: '1',
        gatewayUrl: 'ws://127.0.0.1:5030/api/network-gateway',
        room, macAddress: mac, eth: '1',
        firmware: fixture,
        ...extraAttrs,
      },
    }],
    wires: [],
    code: '// IDF ethernet/basic FIXEDBIN fixture (no compile)',
  });
  expect(setup.ok).toBe(true);
  const verdict = await page.evaluate((ms) => window.OpenHWE2E.run({
    forMs: ms, serialNeedle: 'ETHIP:', telemetryMode: 'detail',
  }), forMs);
  const snap = await page.evaluate(() => window.OpenHWE2E.snapshot());
  // verdict.serial is prefix-capped (4000 chars); snapshot tail carries the
  // late-boot IDF logs. The harness needle-checks the FULL serial text.
  const all = `${String(verdict.serial || '')}\n${String(snap?.serialText || '')}`;
  console.log('ETH_VERDICT', type, JSON.stringify({
    ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
    lines: (all.match(/eth_example: [^\n\r]*/g) || []).slice(0, 20),
    tail: all.slice(-500),
  }));
  expect(verdict.ok).toBe(true);
  expect(verdict.pass).toBe(true);
  expect(all).toContain('eth_example: Ethernet Link Up');
  expect(all).toMatch(/eth_example: Ethernet HW Addr [0-9a-f]{2}:[0-9a-f]{2}:[0-9a-f]{2}:[0-9a-f]{2}:[0-9a-f]{2}:[0-9a-f]{2}/);
  expect(all).toContain('eth_example: Ethernet Got IP Address');
  expect(all).toMatch(/ETHIP:(?!0\.0\.0\.0)\d+\.\d+\.\d+\.\d+/);
  expect(all).toMatch(/ETHGW:\d+\.\d+\.\d+\.\d+/);
  await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
  await page.waitForTimeout(1500);
}

test.describe('IDF Ethernet basic FIXEDBIN (classic EMAC + P4 GMAC)', () => {
  test.setTimeout(420000);

  if (!ONLY || ONLY === 'classic') {
    test('classic ESP32 EMAC: Link Up + HW Addr + DHCP IP via gateway relay', async ({ page }) => {
      await setupPage(page);
      const probe = await probeServed(page, '/firmware/esp32-eth-classic-fixture.bin');
      console.log('ETH_PROBE_CLASSIC', JSON.stringify(probe));
      expect(probe.wasmSha).toBe(PINNED_WASM_SHA256);
      expect(probe.fixtureSha).toBe(CLASSIC_FIXTURE_SHA);
      test.skip(!probe.relay || !probe.phyLink,
        `pinned bridge ${probe.wasmSha} lacks ethernet relay/phy-link exports (relay=${probe.relay} phyLink=${probe.phyLink})`);
      await bootEth(page, {
        type: 'openhw-esp32', fixture: '/firmware/esp32-eth-classic-fixture.bin',
        room: `eth-classic-${Date.now()}`, mac: '24:6F:28:13:00:02',
      });
    });
  }

  if (!ONLY || ONLY === 'cam') {
    test('CAM (ai-thinker-cam, same classic EMAC): Link Up + HW Addr + DHCP IP via gateway relay', async ({ page }) => {
      await setupPage(page);
      const probe = await probeServed(page, '/firmware/esp32-eth-classic-fixture.bin');
      console.log('ETH_PROBE_CAM', JSON.stringify(probe));
      expect(probe.wasmSha).toBe(PINNED_WASM_SHA256);
      expect(probe.fixtureSha).toBe(CLASSIC_FIXTURE_SHA);
      test.skip(!probe.relay || !probe.phyLink,
        `pinned bridge ${probe.wasmSha} lacks ethernet relay/phy-link exports (relay=${probe.relay} phyLink=${probe.phyLink})`);
      await bootEth(page, {
        type: 'openhw-esp32cam', fixture: '/firmware/esp32-eth-classic-fixture.bin',
        room: `eth-cam-${Date.now()}`, mac: '24:6F:28:13:00:03',
      });
    });
  }

  if (!ONLY || ONLY === 'p4') {
    test('ESP32-P4 GMAC: probe rev3 factory/relay, boot via gateway relay (p4Board rev3)', async ({ page }) => {
      const rom = rev300Bytes();
      test.skip(!rom,
        'BLOCKED-ROM: public/firmware/esp32p4_rev300_rom.elf absent or sha mismatch '
        + `(expected ${P4_REV300_SHA}; esp-rom-elfs 20260528 committed at FE md 2af897cd, `
        + 'selected by runner p4Board rev3 opt-in); '
        + 'rev0 ROM + rev>=3.1 image faults in bootloader (Guru 0x19)');
      await setupPage(page);
      const probe = await probeServed(page, '/firmware/esp32-eth-p4-fixture.bin');
      console.log('ETH_PROBE_P4', JSON.stringify(probe));
      expect(probe.wasmSha).toBe(PINNED_WASM_SHA256);
      expect(probe.fixtureSha).toBe(P4_FIXTURE_SHA);
      test.skip(!probe.relay,
        `pinned bridge ${probe.wasmSha} lacks ethernet relay exports (relay=${probe.relay})`);
      // Engine-side readiness probe on the pinned wasm (live-verified
      // 2026-12-15): rev3 factory constructs, relay+phy_link arm rc=0,
      // wifi spec rc=1 (expected: P4 has no radio). If a future pin
      // regresses any of these, this cell must re-skip with the reason
      // named — never weaken into a serial-only pass.
      const factory = await page.evaluate(async () => {
        const bytes = new Uint8Array(await (await fetch('/wasm/esp32sim-bridge.wasm')).arrayBuffer());
        const { instance } = await WebAssembly.instantiate(bytes, {
          env: { host_jit_compile: () => 0, host_jit_release: () => {}, host_log: () => {} },
        });
        const w = instance.exports;
        const mem = () => new Uint8Array(w.memory.buffer);
        const withText = (s, f) => {
          const buf = new TextEncoder().encode(s);
          const p = w.esp32sim_alloc(buf.length);
          try { mem().set(buf, p); return f(p, buf.length); } finally { w.esp32sim_free(p, buf.length); }
        };
        const emu = Number(withText('esp32p4-rev3', (p, n) => w.esp32sim_new_bridge(p, n, 2, 0))) || 0;
        const rec = { emu: emu || null, cpuHz: emu ? Number(w.esp32sim_cpu_hz(emu)) || 0 : 0 };
        if (emu) {
          rec.wifiRc = Number(withText('ssid=ESP-GUEST', (p, n) => w.esp32sim_wifi(emu, p, n)));
          rec.relayRc = Number(w.esp32sim_ethernet_relay(emu, 1));
          rec.relayOffRc = Number(w.esp32sim_ethernet_relay(emu, 0));
          rec.phyLinkRc = Number(w.esp32sim_ethernet_phy_link(emu, 1));
          if (typeof w.esp32sim_delete === 'function') { try { w.esp32sim_delete(emu); } catch { /* probe cleanup */ } }
        }
        return rec;
      });
      console.log('ETH_P4_FACTORY', JSON.stringify(factory));
      expect(factory.emu).toBeTruthy();
      expect(factory.cpuHz).toBe(360000000);
      expect(factory.relayRc).toBe(0);
      expect(factory.phyLinkRc).toBe(0);
      expect(factory.wifiRc).toBe(1); // no radio: runner must not gate relay on this
      await bootEth(page, {
        type: 'openhw-esp32p4', fixture: '/firmware/esp32-eth-p4-fixture.bin',
        room: `eth-p4-${Date.now()}`, mac: '24:6F:28:13:00:04', forMs: 180000,
        extraAttrs: { p4Board: 'rev3' },
      });
    });
  }
});
