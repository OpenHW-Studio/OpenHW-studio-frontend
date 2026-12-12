import { test, expect, chromium } from '@playwright/test';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// UNO R4 cells (Minima + WiFi dual-engine). Compile responses are
// intercepted with locally arduino-cli-built .bin artifacts:
//   arduino-cli compile --fqbn arduino:renesas_uno:minima \
//     --output-dir /tmp/uno-r4-e2e/minima tests/e2e/fixtures/uno-r4-blink
//   arduino-cli compile --fqbn arduino:renesas_uno:unor4wifi \
//     --output-dir /tmp/uno-r4-e2e/wifi  tests/e2e/fixtures/uno-r4-wifi.ino
// (wifi.ino must live in a same-named sketch dir for arduino-cli).
//
// RAM GUARD (2026-12-12 crash lessons): this spec owns ONE browser
// with a unique persistent profile dir, ONE context+page per cell
// (closed between cells), workers=1 (config), and samples the
// renderer RSS from /proc during each cell — aborting the cell if
// the browser tree for THIS profile exceeds 1 GiB. Renderer RSS is
// summed over processes whose cmdline carries our profile dir.
const here = path.dirname(fileURLToPath(import.meta.url));
const BIN = {
  minima: process.env.UNO_R4_MINIMA_BIN || '/tmp/uno-r4-e2e/minima/uno-r4-blink.ino.bin',
  wifi: process.env.UNO_R4_WIFI_BIN || '/tmp/uno-r4-e2e/wifi/uno-r4-wifi.ino.bin'
};
const PROFILE_DIR = `/tmp/uno-r4-pw-profile-${process.pid}`;
const RSS_CAP = 1024 * 1024 * 1024; // 1 GiB for this browser tree

function profileRssBytes() {
  let total = 0;
  for (const pid of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(pid)) continue;
    let cmdline;
    try { cmdline = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8'); } catch { continue; }
    if (!cmdline.includes(PROFILE_DIR)) continue;
    try {
      const st = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
      const m = /VmRSS:\s+(\d+) kB/.exec(st);
      if (m) total += Number(m[1]) * 1024;
    } catch { /* process exited mid-scan */ }
  }
  return total;
}

function interceptCompile(page, binPath) {
  const b64 = fs.readFileSync(binPath).toString('base64');
  // Anchored to the compiler API: '**/compile/**' would also match
  // Vite's own /src/compile/* module loads and break app mount.
  return page.route('**/api/compile**', async (route) => {
    const url = route.request().url();
    const fulfill = (body) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.includes('/compile/async')) return fulfill({ jobId: 'uno-r4-test' });
    if (url.includes('/compile/jobs/')) return fulfill({ status: 'done', result: { hex: b64, buildId: 'uno-r4-test' } });
    return fulfill({ hex: b64, buildId: 'uno-r4-test' });
  });
}

async function runCell(page, { type, code, needle, binPath, forMs = 20000 }) {
  const rssTimer = setInterval(() => {
    const rss = profileRssBytes();
    if (rss > RSS_CAP) {
      console.log(`UNO-R4 RSS-ABORT: ${Math.round(rss / 1048576)}MB > 1024MB cap`);
      process.kill(process.pid, 'SIGTERM');
    }
  }, 1500);
  try {
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
    });
    page.on('pageerror', (err) => console.log('UNO-PAGEERROR:', String(err).slice(0, 300)));
    page.on('console', (msg) => {
      const t = msg.text();
      if (/\[uno-r4\]|BackendCompile|UNO_R4|error/i.test(t)) console.log('UNO-CONSOLE:', t.slice(0, 300));
    });
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
    await interceptCompile(page, binPath);
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => window.OpenHWE2E?.setupCircuit, null, { timeout: 90000 });
    await page.waitForTimeout(2000);
    const setup = await page.evaluate(({ t, c }) => window.OpenHWE2E.setupCircuit({
      components: [{ id: 'uno1', type: t, attrs: {}, x: 100, y: 100 }],
      wires: [],
      code: c
    }), { t: type, c: code });
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(({ ms, n }) => window.OpenHWE2E.run({ forMs: ms, serialNeedle: n }), { ms: forMs, n: needle });
    console.log(`UNO-R4 ${type}:`, JSON.stringify({
      pass: verdict.pass, reasons: verdict.reasons,
      head: (verdict.serial || '').slice(0, 120)
    }));
    expect(verdict.pass).toBe(true);
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(1500);
  } finally {
    clearInterval(rssTimer);
  }
}

const BLINK_CODE = 'void setup(){Serial.begin(115200);pinMode(13,OUTPUT);Serial.println("UNO_R4_READY");}void loop(){digitalWrite(13,HIGH);Serial.println("UNO_R4_TICK");delay(500);digitalWrite(13,LOW);delay(500);}';

test.describe('uno r4', () => {
  test.setTimeout(300000);
  let browser;
  test.beforeAll(async () => {
    browser = await chromium.launchPersistentContext(PROFILE_DIR, {
      headless: true,
      // TLS cell fetches https://127.0.0.1:18443 with a self-signed
      // cert (FetchGateway) — must not fail cert validation.
      ignoreHTTPSErrors: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu']
    });
  });
  test.afterAll(async () => {
    await browser?.close();
    fs.rmSync(PROFILE_DIR, { recursive: true, force: true });
  });
  async function cellPage() {
    // launchPersistentContext IS the context: one page per cell,
    // closed in the test finally (context persists for the file).
    const page = await browser.newPage();
    return { ctx: browser, page };
  }
  test('minima boots + serial ticks', async () => {
    test.skip(!fs.existsSync(BIN.minima), 'minima bin fixture not built');
    const { ctx, page } = await cellPage();
    try {
      await runCell(page, {
        type: 'openhw-uno-r4-minima', code: BLINK_CODE,
        needle: 'UNO_R4_TICK', binPath: BIN.minima
      });
    } finally { await page.close(); }
  });
  test('wifi boots + scan/connect/http (dual-engine)', async () => {
    test.skip(!fs.existsSync(BIN.wifi), 'wifi bin fixture not built');
    const { ctx, page } = await cellPage();
    try {
      // uno-r4-wifi.ino: scan -> WiFi.begin -> HTTP GET 127.0.0.1:18765.
      // The browser FetchGateway maps the TCP exchange onto fetch().
      await runCell(page, {
        type: 'openhw-uno-r4-wifi', code: 'void setup(){} void loop(){}',
        needle: 'ALL-DONE', binPath: BIN.wifi, forMs: 45000
      });
    } finally { await page.close(); }
  });

  test('wifi tls https GET (dual-engine, FetchGateway)', async () => {
    const tlsBin = process.env.UNO_R4_TLS_BIN || '/tmp/uno-r4-e2e/tls/uno-r4-tls.ino.bin';
    test.skip(!fs.existsSync(BIN.wifi), 'wifi bin fixture not built');
    test.skip(!fs.existsSync(tlsBin), 'tls bin fixture not built');
    test.skip(!fs.existsSync('/tmp/uno-tls-cert.pem'), 'tls fixtures not generated (openssl req -x509 ... /tmp/uno-tls-{key,cert}.pem)');
    const tlsServer = https.createServer(
      { key: fs.readFileSync('/tmp/uno-tls-key.pem'), cert: fs.readFileSync('/tmp/uno-tls-cert.pem') },
      // FetchGateway fetch()es from the http://localhost:5225 origin:
      // without ACAO the browser blocks reading the body (CORS).
      (req, res) => { res.writeHead(200, { 'Access-Control-Allow-Origin': '*' }); res.end('tls-browser-ok'); }
    );
    await new Promise((r) => tlsServer.listen(18443, '127.0.0.1', r));
    const { ctx, page } = await cellPage();
    try {
      // uno-r4-tls.ino: WiFiSSLClient GET https://127.0.0.1:18443/ -> TLS-BROWSER-OK
      // Code MUST differ from the wifi cell's stub: the FE compile cache
      // (offlineCache hexKey = hash(code+board)) is shared across cells in
      // this persistent profile, and identical code+board returned the
      // cached WIFI firmware for this cell (2026-12-12 baseline failure).
      const tlsCode = fs.readFileSync(path.join(here, 'fixtures', 'uno-r4-tls', 'uno-r4-tls.ino'), 'utf8');
      await runCell(page, {
        type: 'openhw-uno-r4-wifi', code: tlsCode,
        needle: 'TLS-BROWSER-OK', binPath: tlsBin, forMs: 45000
      });
    } finally {
      await page.close();
      tlsServer.close();
    }
  });
});
