import { test, expect } from '@playwright/test';
import fs from 'node:fs';

// ESP32-S31 Ethernet FIXEDBIN cell (IDF v6.1 ethernet/basic, GMAC).
// Fixture committed at FE md 67054f10 (public/firmware/
// esp32-eth-s31-fixture.bin sha256 61457b30...; NOTICE
// public/firmware/esp32-eth-NOTICE.txt still marks it BLOCKED — the
// main lane unblocks that note when the repin below mirrors; this
// lane does not edit it while the FE pin still traps). Engine
// evidence: docs/evidence/eth-fixtures/README.md S31 section —
// pristine IDF v6.1 examples/ethernet/basic (fff9895c) built with
// YT8531 init off (modelled PHY is LAN8720A; generic 802.3 driver).
//
// Engine fix: a5eafc4e "fix(s31-eth): naturally-aligned sub-word
// GMAC accesses lane-extract instead of misaligned trap" (engine
// md). Pre-fix, the guest panics in app_main MAC init on an LHU at
// GMAC+0x46 (emacaddr0low extract) — MCAUSE 4 reboot loop, zero
// eth_basic_example lines. Post-fix native boot (20 s, 0
// exceptions, docs/evidence/eth-fixtures/eth-s31-postfix-boot.
// stdout.txt) reaches:
//
//   esp_eth.netif.netif_glue: ethernet attached to netif
//   eth_basic_example: Ethernet Started
//   eth_basic_example: Ethernet Link Up
//   eth_basic_example: Ethernet HW Addr 12:20:30:40:50:61
//   eth_basic_example: Ethernet Speed: 100Mbps, full duplex
//
// S31 tokens differ from classic/P4 (v5.5.4 TAG eth_example): the
// v6.1 example TAG is eth_basic_example — asserts below use the
// S31-native tokens verbatim. The MAC is the engine default
// natively; in-browser the runner may seed attrs.macAddress via
// esp32sim_set_mac, so the HW Addr assert is the token pattern
// (ETHS31_HWADDR logs the captured address verbatim; do not pin
// 12:20:30:40:50:61 in-browser). No IP natively (CLI has no relay
// flag); DHCP completion is this cell's FE proof through the
// unified gateway (:5030) behind the runner ethernet relay —
// same circuit as the sibling classic/P4 cell
// (esp32sim-ethernet-chips.spec.js, agent/eth-cells): board attrs
// gateway:1 + gatewayUrl + room + eth:1 (+ macAddress); the
// runner's startGateway (esp32sc-runner.ts) drives
// esp32sim_ethernet_relay(1) and, for eth:1 boards,
// esp32sim_ethernet_phy_link up. On gateway DHCP the evidence
// README recipe expects the same IP block as classic/P4:
// "Ethernet Got IP Address", "ETHIP:<ip>" / "ETHMASK:<ip>" /
// "ETHGW:<ip>" (do not assert the leased address itself).
//
// REPIN GATE: the eth cell test.skips BLOCKED-pin while
// PINNED_WASM_SHA256's prefix is in KNOWN_PRE_FIX_PIN_PREFIXES
// (3887ce52, 34d06c9c, e31297db, 2096f870, b2bf0d9f — every pin
// predating engine a5eafc4e). Repin-21 fa57dfae (engine a5eafc4e)
// mirrored + const bumped by the main lane: prefix fa57dfae is
// not denylisted, gate clear. The probe cell is pin-agnostic
// truth: served wasm sha == PINNED, bridge constructs esp32s31
// @ 320 MHz (esp32sim-chips.spec.js S31 construct pattern), relay
// exports present; it also logs the gate verdict. A
// feature-probe of the sub-word fix itself is not possible
// through the bridge JS seam (the fix is in the guest bus path),
// hence denylist + construct.
//
// Live run 2026-12-15 (pin fa57dfae1f0ff4d106c396faf1eddefbaf3897cb811a10da7018db0705dc8cfc = repin-21; fresh build, preview :5557 served-sha verified fa57dfae, serial --workers=1):
//   PASS probe (served sha == pin, fixture sha 61457b30..., s31 bridge @320000000 Hz, relay+phyLink exports)
//   PASS eth (3.2m): runner log ethernet phy link {"chip":"esp32s31","up":1,"rc":0} — phy_link accepted on S31; no gateway-AP refusal logged (startGateway passed the esp32sim_wifi gate on S31: relay frames flowed out/in, gateway status {"room":"eth-s31-...","ip":"192.168.4.5","up":true}). Guest verbatim: esp_eth.netif.netif_glue: ethernet attached to netif / eth_basic_example: Ethernet Started / Ethernet Link Up / Ethernet HW Addr 12:20:30:40:50:61 (engine default — the macAddress attr 24:6F:28:13:00:05 seeded via esp32sim_set_mac did NOT override the GMAC address the driver reads; captured verbatim in ETHS31_HWADDR) / Ethernet Speed: 100Mbps, full duplex / esp_netif_handlers: eth ip: 192.168.4.5, mask: 255.255.255.0, gw: 192.168.4.1 / eth_basic_example: Ethernet Got IP Address / ETHIP:192.168.4.5 / ETHMASK:255.255.255.0 / ETHGW:192.168.4.1; 0 Guru Meditation. Token spellings matched the evidence recipe exactly — no assert adjustment needed. 2 passed (3.3m).
//
// Env: ETHS31_ONLY=probe|eth (default: both; probe registered
// first and run serially before eth when both are selected).

const ONLY = process.env.ETHS31_ONLY || '';
const PINNED_WASM_SHA256 = '5bf4cf9576ceaf65f9e9583266d1faed510b22f6e9a99eaa209387e4ba6b7b50';
const KNOWN_PRE_FIX_PIN_PREFIXES = ['3887ce52', '34d06c9c', 'e31297db', '2096f870', 'b2bf0d9f'];
const S31_FIXTURE_SHA = '61457b3078f9c09eea367a38ccf8e1cf0ad78a6a007033830fbb59754eeff08f';
const FIXTURE_URL = '/firmware/esp32-eth-s31-fixture.bin';

const pinnedPrefix = PINNED_WASM_SHA256.slice(0, 8);
const pinPreFix = KNOWN_PRE_FIX_PIN_PREFIXES.includes(pinnedPrefix);
const BLOCKED_PIN_REASON =
  `BLOCKED-pin: PINNED_WASM_SHA256 prefix ${pinnedPrefix} is a known pre-fix pin `
  + `(denylist ${KNOWN_PRE_FIX_PIN_PREFIXES.join(',')}; engine fix a5eafc4e sub-word GMAC `
  + 'lane-extract not in pin — guest traps on LHU at GMAC+0x46 in app_main MAC init). '
  + 'Main lane: mirror repin-21 (bridge from engine >= a5eafc4e) and bump '
  + 'PINNED_WASM_SHA256 in this spec; the eth cell then un-skips.';

function dumpSerial(name, serial) {
  try {
    fs.mkdirSync('.tmp-vitest/logs', { recursive: true });
    fs.writeFileSync(`.tmp-vitest/logs/${name}`, String(serial || ''));
  } catch { /* diagnostics only */ }
}

async function setupPage(page) {
  page.on('pageerror', (e) => console.log('ETHS31_PAGEERROR:', String(e.message || e).slice(0, 300)));
  page.on('console', (m) => {
    const t = m.text();
    if (/Esp32ScRunner\] (ethernet|gateway)/.test(t)) console.log('ETHS31_WORKER:', t.slice(0, 300));
  });
  await page.route('**/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/compile')) return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });
  await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 30000 });
  await page.waitForTimeout(3000);
}

async function probeServed(page) {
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
    const mem = () => new Uint8Array(w.memory.buffer);
    const withText = (s, f) => {
      const buf = new TextEncoder().encode(s);
      const p = w.esp32sim_alloc(buf.length);
      try { mem().set(buf, p); return f(p, buf.length); } finally { w.esp32sim_free(p, buf.length); }
    };
    // Bridge construct (esp32sim-chips.spec.js S31 pattern):
    // esp32sim_new_bridge('esp32s31', flashMb=2, psramMb=0) non-null
    // at 320 MHz on every modern pin — proves the S31 machine the
    // eth cell boots, independent of the GMAC fix.
    let s31Bridge = false;
    let s31CpuHz = 0;
    if (has('esp32sim_new_bridge') && has('esp32sim_cpu_hz')) {
      const emu = Number(withText('esp32s31', (p, n) => w.esp32sim_new_bridge(p, n, 2, 0))) || 0;
      s31Bridge = !!emu;
      s31CpuHz = emu ? Number(w.esp32sim_cpu_hz(emu)) || 0 : 0;
      if (emu && has('esp32sim_delete')) { try { w.esp32sim_delete(emu); } catch { /* probe cleanup */ } }
    }
    return {
      wasmSha, fixtureSha,
      relay: has('esp32sim_ethernet_relay') && has('esp32sim_ethernet_take')
        && has('esp32sim_ethernet_ptr') && has('esp32sim_ethernet_len') && has('esp32sim_ethernet_receive'),
      phyLink: has('esp32sim_ethernet_phy_link'),
      s31Bridge, s31CpuHz,
    };
  }, { wasmUrl: '/wasm/esp32sim-bridge.wasm', fixtureUrl: FIXTURE_URL });
}

test.describe('IDF Ethernet basic FIXEDBIN (ESP32-S31 GMAC, eth_basic_example)', () => {
  test.setTimeout(420000);

  if (!ONLY || ONLY === 'probe') {
    test('probe: served sha == pin, bridge constructs esp32s31 @320MHz, relay exports present', async ({ page }) => {
      await setupPage(page);
      const probe = await probeServed(page);
      console.log('ETHS31_PROBE', JSON.stringify(probe));
      console.log('ETHS31_PIN_GATE', JSON.stringify({
        pinnedPrefix, preFix: pinPreFix,
        verdict: pinPreFix ? 'BLOCKED-pin pre-repin21' : 'post-repin21 candidate (denylist clear)',
      }));
      expect(probe.wasmSha).toBe(PINNED_WASM_SHA256);
      expect(probe.fixtureSha).toBe(S31_FIXTURE_SHA);
      expect(probe.s31Bridge).toBe(true);
      expect(probe.s31CpuHz).toBe(320000000);
      expect(probe.relay).toBe(true);
    });
  }

  if (!ONLY || ONLY === 'eth') {
    test('ESP32-S31 GMAC: Link Up + HW Addr + DHCP IP via gateway relay', async ({ page }) => {
      test.skip(pinPreFix, BLOCKED_PIN_REASON);
      await setupPage(page);
      const probe = await probeServed(page);
      console.log('ETHS31_PROBE_ETH', JSON.stringify(probe));
      expect(probe.wasmSha).toBe(PINNED_WASM_SHA256);
      expect(probe.fixtureSha).toBe(S31_FIXTURE_SHA);
      expect(probe.s31Bridge).toBe(true);
      expect(probe.s31CpuHz).toBe(320000000);
      test.skip(!probe.relay,
        `pinned bridge ${probe.wasmSha} lacks ethernet relay exports (relay=${probe.relay})`);
      const setup = await page.evaluate((cfg) => window.OpenHWE2E.setupCircuit(cfg), {
        components: [{
          id: 'board1', type: 'openhw-esp32s31', x: 100, y: 100,
          attrs: {
            gateway: '1',
            gatewayUrl: 'ws://127.0.0.1:5030/api/network-gateway',
            room: `eth-s31-${Date.now()}`, macAddress: '24:6F:28:13:00:05', eth: '1',
            firmware: FIXTURE_URL,
          },
        }],
        wires: [],
        code: '// IDF v6.1 ethernet/basic FIXEDBIN fixture (no compile)',
      });
      expect(setup.ok).toBe(true);
      const verdict = await page.evaluate((ms) => window.OpenHWE2E.run({
        forMs: ms, serialNeedle: 'ETHIP:', telemetryMode: 'detail',
      }), 180000);
      const snap = await page.evaluate(() => window.OpenHWE2E.snapshot());
      // verdict.serial is prefix-capped (4000 chars); snapshot tail
      // carries the late-boot IDF logs. The harness needle-checks
      // the FULL serial text (verdict.pass/reasons).
      const all = `${String(snap?.serialText || '')}\n${String(verdict.serial || '')}`;
      dumpSerial('eth-s31-serial.txt', all);
      const hw = /eth_basic_example: Ethernet HW Addr ([0-9a-f]{2}:[0-9a-f]{2}:[0-9a-f]{2}:[0-9a-f]{2}:[0-9a-f]{2}:[0-9a-f]{2})/.exec(all);
      console.log('ETHS31_VERDICT', JSON.stringify({
        ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
        lines: (all.match(/eth_basic_example: [^\n\r]*/g) || []).slice(0, 20),
        tail: all.slice(-500),
      }));
      console.log('ETHS31_HWADDR', hw ? hw[1] : '(none captured)');
      expect(verdict.ok).toBe(true);
      expect(verdict.pass).toBe(true);
      // S31-native tokens (post-fix native boot, verbatim).
      expect(all).toContain('esp_eth.netif.netif_glue: ethernet attached to netif');
      expect(all).toContain('eth_basic_example: Ethernet Started');
      expect(all).toContain('eth_basic_example: Ethernet Link Up');
      expect(all).toMatch(/eth_basic_example: Ethernet HW Addr [0-9a-f]{2}:[0-9a-f]{2}:[0-9a-f]{2}:[0-9a-f]{2}:[0-9a-f]{2}:[0-9a-f]{2}/);
      expect(all).toContain('eth_basic_example: Ethernet Got IP Address');
      expect(all).toMatch(/ETHIP:(?!0\.0\.0\.0)\d+\.\d+\.\d+\.\d+/);
      expect(all).toMatch(/ETHGW:\d+\.\d+\.\d+\.\d+/);
      await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
      await page.waitForTimeout(1500);
    });
  }
});
