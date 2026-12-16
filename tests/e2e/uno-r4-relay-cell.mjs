// Browser WiFiServer relay cell (adapted from tests/e2e/uno-r4.spec.js runCell):
// wifi board + compiled r4server bin (intercepted compile) -> guest
// SERVER-READY (relay bound 18080 via backend relay WS) -> external TCP
// client (this node process) connects -> guest replies server-ok ->
// guest serial SERVER-DONE. External evidence printed verbatim.
import fs from 'node:fs';
import net from 'node:net';
import { createRequire } from 'node:module';

const req = createRequire('/home/danish1075/Documents/simulator/wt-unor4/package.json');
const { chromium } = req('@playwright/test');

const BASE = process.env.PW_BASE_URL || 'http://127.0.0.1:5225';
const BIN = process.env.UNO_R4_SERVER_BIN || '/tmp/uno-r4-e2e/server/r4server.ino.bin';
const CODE = fs.readFileSync('/home/danish1075/Documents/uno r4/npm/test/fixtures/sketches/r4server/r4server.ino', 'utf8');
const GUEST_PORT = 18080;
const PROFILE_DIR = `/tmp/uno-r4-relay-pw-profile-${process.pid}`;
const RSS_CAP = 1024 * 1024 * 1024;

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
    } catch { /* exited mid-scan */ }
  }
  return total;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let relayPortFromConsole = null;

async function main() {
  if (!fs.existsSync(BIN)) throw new Error(`missing bin ${BIN}`);
  const rssTimer = setInterval(() => {
    const rss = profileRssBytes();
    if (rss > RSS_CAP) { console.log(`RELAY-CELL RSS-ABORT ${Math.round(rss / 1048576)}MB`); process.kill(process.pid, 'SIGTERM'); }
  }, 1500);

  const browser = await chromium.launchPersistentContext(PROFILE_DIR, {
    headless: true,
    ignoreHTTPSErrors: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  });
  let tcp = null;
  try {
    const page = await browser.newPage();
    await page.addInitScript(() => { window.localStorage.setItem('openhw-tour-completed', 'true'); });
    page.on('pageerror', (err) => console.log('RELAY-CELL-PAGEERROR:', String(err).slice(0, 300)));
    page.on('console', (msg) => {
      const t = msg.text();
      if (/uno-r4-relay|uno-r4|SERVER-|error/i.test(t)) {
        console.log('RELAY-CELL-CONSOLE:', t.slice(0, 300));
        const m = /\[uno-r4-relay\] listening port=(\d+)/.exec(t);
        if (m) relayPortFromConsole = Number(m[1]);
      }
    });
    page.on('websocket', (ws) => {
      console.log('RELAY-CELL-WS:', ws.url());
      ws.on('framereceived', (f) => console.log('RELAY-CELL-WS-RECV:', String(f.payload).slice(0, 200)));
      ws.on('framesent', (f) => console.log('RELAY-CELL-WS-SENT:', String(f.payload).slice(0, 200)));
    });

    const b64 = fs.readFileSync(BIN).toString('base64');
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
    await page.route('**/api/compile**', async (route) => {
      const url = route.request().url();
      const fulfill = (body) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
      if (url.includes('/compile/async')) return fulfill({ jobId: 'uno-r4-relay-test' });
      if (url.includes('/compile/jobs/')) return fulfill({ status: 'done', result: { hex: b64, buildId: 'uno-r4-relay-test' } });
      return fulfill({ hex: b64, buildId: 'uno-r4-relay-test' });
    });

    await page.goto(`${BASE}/simulator`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => window.OpenHWE2E?.setupCircuit, null, { timeout: 90000 });
    await page.waitForTimeout(2000);
    const setup = await page.evaluate(({ t, c }) => window.OpenHWE2E.setupCircuit({
      components: [{ id: 'uno1', type: t, attrs: {}, x: 100, y: 100 }], wires: [], code: c,
    }), { t: 'openhw-uno-r4-wifi', c: CODE });
    console.log('RELAY-CELL setup:', JSON.stringify(setup));

    // Start the run (fixed sleep window inside run()); interact while it sleeps.
    const runPromise = page.evaluate(() => window.OpenHWE2E.run({ forMs: 60000, serialNeedle: 'SERVER-DONE' }));
    runPromise.catch((e) => console.log('RELAY-CELL run rejected:', String(e).slice(0, 300)));

    // Poll live serial until SERVER-READY (relay bound + guest listening).
    let serial = '';
    const t0 = Date.now();
    while (Date.now() - t0 < 120000) {
      const snap = await page.evaluate(() => window.OpenHWE2E.snapshot()).catch(() => null);
      serial = snap?.serialText || '';
      if (serial.includes('SERVER-READY')) break;
      if (serial.includes('SERVER-BIND-FAIL')) break;
      await sleep(700);
    }
    console.log('RELAY-CELL serial-at-ready:', JSON.stringify(serial.slice(-500)));
    console.log('RELAY-CELL relayPortFromConsole:', relayPortFromConsole);
    if (!serial.includes('SERVER-READY')) throw new Error('guest never reached SERVER-READY');

    const port = relayPortFromConsole || GUEST_PORT;
    console.log(`RELAY-CELL external TCP connect -> 127.0.0.1:${port}`);
    const received = [];
    tcp = net.createConnection({ host: '127.0.0.1', port });
    tcp.on('data', (d) => { received.push(String(d)); console.log('RELAY-CELL TCP-RECV:', JSON.stringify(String(d))); });
    await new Promise((resolve, reject) => { tcp.once('connect', resolve); tcp.once('error', reject); });
    console.log('RELAY-CELL TCP connected, sending ping-from-client');
    tcp.write('ping-from-client\n');
    const t1 = Date.now();
    while (Date.now() - t1 < 40000 && !received.join('').includes('server-ok')) await sleep(300);
    console.log('RELAY-CELL tcp received:', JSON.stringify(received.join('')));

    const verdict = await runPromise;
    console.log('RELAY-CELL verdict:', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
      serialHead: (verdict.serial || '').slice(0, 400),
      serialTail: (verdict.serial || '').slice(-600),
    }));
    const allSerial = verdict.serial || '';
    const checks = {
      setupOk: setup.ok === true,
      guestReady: allSerial.includes('SERVER-READY'),
      guestClient: allSerial.includes('SERVER-CLIENT'),
      guestReq: allSerial.includes('SERVER-REQ:ping-from-client'),
      guestDone: allSerial.includes('SERVER-DONE'),
      tcpServerOk: received.join('').includes('server-ok'),
      verdictPass: verdict.pass === true,
    };
    console.log('RELAY-CELL checks:', JSON.stringify(checks));
    const pass = Object.values(checks).every(Boolean);
    console.log(pass ? 'RELAY-CELL-PASS' : 'RELAY-CELL-FAIL');
    try { await page.evaluate(() => window.OpenHWE2E.stop()); } catch { /* ignore */ }
    await sleep(1200);
    if (!pass) process.exitCode = 1;
  } finally {
    clearInterval(rssTimer);
    try { tcp?.destroy(); } catch { /* ignore */ }
    await browser.close().catch(() => {});
    fs.rmSync(PROFILE_DIR, { recursive: true, force: true });
  }
}
main().catch((e) => { console.error('RELAY-CELL-ERROR:', String(e?.stack || e).slice(0, 2000)); process.exitCode = 1; });
