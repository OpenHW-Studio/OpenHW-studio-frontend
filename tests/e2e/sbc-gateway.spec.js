import { test, expect } from '@playwright/test';

/**
 * rp4b (sbc-emu WASM) real-internet proof through the OpenHW unified
 * gateway — browser-compile primary lane (AGENTS.md: e2e serially per file,
 * TMPDIR=$PWD/.tmp-vitest, PW_BASE_URL at this lane's own vite).
 *
 * The runner bridges the guest NIC's raw Ethernet frames to the gateway
 * (own ?sessionId=sbc-rp4b-… room, via GatewayLink + the engine's
 * sbc_net_frame import / sbc_net_bridge bridge mode). This spec types the
 * DHCP/DNS/HTTP/ping oracle into the resumed BusyBox guest over UART and
 * asserts the gateway-issued lease, the [SBCNET ip=…] host telemetry, a
 * real example.com answer and ICMP replies in the run verdict's serial.
 *
 * Requires a gateway on ws://127.0.0.1:5109 (VITE_GATEWAY_URL at vite
 * start) — see docs/sbc-emu-rp4b.md. With no gateway the runner leaves
 * the guest on its stock isolated local network and this spec's lease /
 * Example Domain assertions fail by design.
 */

const IGNORED = /favicon|WebGL|AudioContext|Invalid DOM property|fontSize|fontFamily|unique "key" prop|Check the render method of|ERR_NAME_NOT_RESOLVED|Monaco initialization/;

async function openSimulator(page) {
  await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
  // Same HMR-reload suppression as pi-console.spec.js: other lanes' edits
  // (and first-run dependency optimization) must not destroy this run's
  // execution context mid-guest-boot.
  await page.routeWebSocket((url) => url.host === 'localhost:5227', (ws) => {
    const server = ws.connectToServer();
    server.onMessage((msg) => {
      if (/"type":"(update|full-reload)"/.test(String(msg))) return;
      ws.send(msg);
    });
  });
  await page.route('**/@vite/client*', async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replaceAll('location.reload()', "console.debug('[sbc-gateway spec] suppressed vite full reload')");
    await route.fulfill({ response, body });
  });
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 90000 });
}

async function waitSerialInput(page, boardId, text) {
  const end = Date.now() + 60000;
  while (Date.now() < end) {
    const r = await page.evaluate(({ id, t }) => window.OpenHWE2E.serialInput(t, id),
      { id: boardId, t: text });
    if (r.ok) return;
    await page.waitForTimeout(250);
  }
  throw new Error('serialInput unavailable for ' + boardId);
}

test.describe('rp4b sbc-emu guest internet through the unified gateway', () => {
  test.setTimeout(300000);

  test('DHCP lease + DNS + HTTP + ping from the real guest', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    });

    await openSimulator(page);
    const setup = await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [{ id: 'rp4b1', type: 'openhw-rp4b', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code: '# rp4b shell commands are typed into the guest UART\n',
    }));
    expect(setup.ok, JSON.stringify(setup)).toBe(true);
    await page.waitForTimeout(800);

    const runP = page.evaluate(() => window.OpenHWE2E.run({
      // Output-only needle: the typed echo contains GWNET_$((6*7)), the
      // guest's printed output contains GWNET_42.
      forMs: 180000, serialNeedle: 'GWNET_42', telemetryMode: 'detail',
    }));
    await waitSerialInput(page, 'rp4b1', 'echo READY > /dev/ttyAMA0\n');

    const type = async (line, settleMs = 400) => {
      await page.evaluate((text) => window.OpenHWE2E.serialInput(text + '\n', 'rp4b1'), line);
      await page.waitForTimeout(settleMs);
    };
    await type('ifconfig eth0 up');
    await type("printf '%s\\n' '#!/bin/sh' 'case \"$1\" in' 'bound|renew) ifconfig $interface $ip netmask $mask up; route add default gw $router; for d in $dns; do echo nameserver $d; done > /etc/resolv.conf;;' 'esac' > /tmp/ds.sh");
    await type('chmod +x /tmp/ds.sh');
    await type('udhcpc -i eth0 -n -q -t 5 -T 3 -s /tmp/ds.sh; echo DHCP_RC=$?', 12000);
    await type('ifconfig eth0');
    await type('nslookup example.com', 8000);
    // To a file first: streaming the body straight to the UART interleaves
    // the next typed command's echo into the HTML head.
    await type('wget -qO /tmp/ex.html http://example.com/; echo WGET_RC=$?; wc -c /tmp/ex.html; head -c 200 /tmp/ex.html; echo', 18000);
    await type('ping -c 2 -W 3 1.1.1.1', 15000);
    await type('echo GWNET_$((6*7))');

    const verdict = await runP;
    console.log('SBCGW_VERDICT:', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass,
      serialTail: (verdict.serial || '').slice(-3000),
    }));
    expect(verdict.ok).toBe(true);
    const serial = verdict.serial || '';
    // The gateway leased the guest (runner telemetry + udhcpc's own line).
    expect(serial).toMatch(/\[SBCNET ip=192\.168\.4\.\d+/);
    expect(serial).toMatch(/lease of 192\.168\.4\.\d+ obtained from 192\.168\.4\.1/);
    // Real external DNS answer + HTTP body + ICMP through NAT.
    expect(serial).toContain('example.com');
    expect(serial).toContain('Example Domain');
    expect(serial).toMatch(/2 packets transmitted, 2 packets received/);
    try { await page.evaluate(() => window.OpenHWE2E.stop()); } catch { /* navigation */ }
    expect(errors.filter((e) => !IGNORED.test(e))).toEqual([]);
  });
});
