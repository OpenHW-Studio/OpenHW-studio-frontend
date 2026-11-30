import { test, expect } from '@playwright/test';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// esp32sim forwarded-HCI proof in the REAL WebUI. The board boots a curated
// IDF NimBLE GATT-server flash image (S3/C3/C6) and a tiny symbol ELF. The
// esp32sc runner installs the virtual controller, opts into HCI forwarding,
// and opens a binary WebSocket relay to a real Bumble 0.0.231 central started
// by this spec. Every H4 byte crosses the same WASM ABI the clone's
// `ble-hci-bumble-proof.mjs` uses; nothing is synthesized by the harness.
const PEER = fileURLToPath(new URL('../../../sperte/esp32sim/wasm/openhw-probe/ble-hci-bumble-peer.py', import.meta.url));
const CHIPS = [
  { key: 's3', type: 'openhw-esp32s3' },
  { key: 'c3', type: 'openhw-esp32c3' },
  { key: 'c6', type: 'openhw-esp32c6' },
];

async function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

async function startPeer(port) {
  const events = [];
  const log = [];
  const proc = spawn('python3', [PEER, String(port)], { stdio: ['ignore', 'pipe', 'pipe'] });
  proc.stdout.on('data', (chunk) => {
    for (const line of String(chunk).split('\n')) {
      if (!line.trim()) continue;
      try { events.push(JSON.parse(line)); } catch { log.push(line); }
    }
  });
  proc.stderr.on('data', (chunk) => log.push(String(chunk).slice(0, 1000)));
  const until = Date.now() + 25000;
  while (Date.now() < until && !events.some((e) => e.event === 'ready')) {
    await new Promise((r) => setTimeout(r, 50));
  }
  if (!events.some((e) => e.event === 'ready')) {
    proc.kill();
    throw new Error(`Bumble peer did not start: ${log.join(' | ').slice(0, 500)}`);
  }
  return { proc, events, log };
}

async function rearm(page) {
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 30000 });
  await page.waitForTimeout(3000);
}

test.describe('esp32sim forwarded HCI: Bumble GATT through the WebUI', () => {
  test.setTimeout(360000);

  for (const chip of CHIPS) {
    test(`${chip.key}: Bumble reads and writes the guest GATT over forwarded H4`, async ({ page }) => {
      const workerLines = [];
      page.on('pageerror', (e) => console.log('SC_HCI_PAGEERROR:', String(e.message || e).slice(0, 300)));
      page.on('console', (m) => {
        const t = m.text();
        if (/Esp32ScRunner|esp32sim/i.test(t)) {
          workerLines.push(t);
          console.log('SC_HCI_WORKER:', t.slice(0, 500));
        }
      });
      // Neutralise Vite's HMR client: other lanes edit shared sources during
      // this long run and a full reload would destroy the evaluate context.
      // The app's modules still load; only the reload socket is removed.
      await page.route('**/@vite/client', (route) => route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        // Vite transforms every module with `import { createHotContext } from
        // '/@vite/client'`; keep those exports, drop only the reload socket.
        body: `export function createHotContext(){return {accept(){},dispose(){},invalidate(){},prune(){},on(){},off(){},send(){}}}
export function injectQuery(url){return url}
export function updateStyle(){}
export function removeStyle(){}`,
      }));
      await page.route('**/api/**', (route) => {
        const url = route.request().url();
        if (url.includes('/compile')) return route.continue();
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      });
      await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
      await rearm(page);

      for (let attempt = 0; attempt < 3; attempt++) {
        workerLines.length = 0;
        const port = await freePort();
        let peer = null;
        try {
          // Other lanes edit shared UI sources while this suite runs; a Vite
          // full reload can destroy the evaluate context mid-run. Retry the
          // whole circuit with a fresh peer and page, as the older cells do.
          if (attempt > 0) await rearm(page);
          peer = await startPeer(port);
          const cfg = {
            components: [{
              id: 'board1', type: chip.type, x: 100, y: 100,
              attrs: {
                // The page's board-loop prologue wraps a firmware URL in
                // FIXEDBIN: itself; adding it here would double the prefix.
                firmware: `/firmware/esp32sc-${chip.key}-hci-ble-flash.bin`,
                ble: 1,
                bleElfUrl: `/firmware/esp32sc-${chip.key}-hci-ble-${chip.key === 'c6' ? 'app.elf' : 'symbols.elf'}`,
                bleForwardMode: 1,
                bleHciRelayUrl: `ws://127.0.0.1:${port}`,
              },
            }],
            wires: [],
            code: '// fixed NimBLE GATT-server firmware (FIXEDBIN)',
          };
          const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), cfg);
          expect(setup.ok).toBe(true);
          const verdict = await page.evaluate(() => window.OpenHWE2E.run({
            forMs: 30000, serialNeedle: 'Characteristic defined!', telemetryMode: 'detail',
          }));
          console.log('SC_HCI_VERDICT', JSON.stringify({
            ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
            tail: String(verdict.serial || '').slice(-300),
          }));
          expect(verdict.ok).toBe(true);
          expect(verdict.pass).toBe(true);
          expect(verdict.reasons || []).toEqual([]);
          expect(String(verdict.serial)).toContain('Starting BLE work!');
          expect(String(verdict.serial)).toContain('Characteristic defined!');

          const lines = workerLines.join('\n');
          expect(lines).toContain(`"url":"ws://127.0.0.1:${port}"`);
          expect(lines).toContain('"dir":"guest-to-relay"');
          expect(lines).toContain('"dir":"relay-to-guest"');
          // First H4 command of the guest stack: HCI Reset (0x0c03).
          expect(lines).toContain('"hex":"01030c00"');

          const names = peer.events.map((e) => e.event);
          console.log('SC_HCI_BUMBLE', JSON.stringify(names));
          expect(names).toContain('advertisement');
          expect(names).toContain('connected');
          expect(names).toContain('gatt-complete');
          expect(peer.events.some((e) => e.event === 'read' && e.value === '48656c6c6f20576f726c642073617973204e65696c')).toBe(true);
          expect(peer.events.some((e) => e.event === 'write' && e.value === '4f4857')).toBe(true);
          expect(peer.events.some((e) => e.event === 'read-back' && e.value === '4f4857')).toBe(true);
          await page.evaluate(() => window.OpenHWE2E.stop());
          return;
        } catch (e) {
          const msg = String(e?.message || e);
          console.log('SC_HCI_RETRY', attempt, msg.slice(0, 200));
          try { await page.evaluate(() => window.OpenHWE2E?.stop?.()); } catch { /* ignore */ }
          try { peer?.proc.kill(); } catch { /* ignore */ }
          if (attempt === 2 || !/Execution context was destroyed|navigation|Target closed|OpenHWE2E|setupCircuit/i.test(msg)) throw e;
        }
      }
    });
  }
});
