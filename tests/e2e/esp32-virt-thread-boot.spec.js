import { test, expect } from '@playwright/test';
import fs from 'node:fs';

// Full guest serial dumps go to files: the line reporter truncates long
// console messages, which would hide the very lines under test.
function dumpSerial(name, serial) {
  try {
    fs.mkdirSync('.tmp-vitest/logs', { recursive: true });
    fs.writeFileSync(`.tmp-vitest/logs/${name}`, String(serial || ''));
  } catch { /* diagnostics only */ }
}

// Real IDF guest firmware boot cells for the Thread / 802.15.4 + Zigbee
// rows on ESP32-C6 (see public/firmware/esp32sc-c6-thread-zigbee-NOTICE.txt
// for provenance/sha256; native-CLI evidence in the esp32sim repo
// docs/evidence/c6-thread-zigbee-boot/). The board boots the curated
// merged flash image via the same FIXEDBIN path as the HCI BLE cells;
// the OT CLI is then driven over UART0 through OpenHWE2E.serialInput,
// exactly like the native --inject-on proof:
//   ot state          -> disabled / Done   (before any dataset)
//   ot version        -> openthread-esp32/...
// The Zigbee coordinator needs no input: boot to ZBOSS init + formed
// network + steering, single POWERON (no boot loop).
// Multi-node Thread/Zigbee transit is NOT claimed here (radio-relay
// cells cover PSDU transit); CCA/multicast caveats are engine-side.

const OT_FW = '/firmware/esp32sc-c6-thread-otcli.bin';
const ZB_FW = '/firmware/esp32sc-c6-zigbee-switch.bin';
// C5/H2 images: see public/firmware/esp32sc-c5h2-thread-zigbee-NOTICE.txt
// (engine cac94192; C5 fixes in pin 3a8cd6c2, H2 MODEM_BB fix pending).
const C5_OT_FW = '/firmware/esp32sc-c5-thread-otcli.bin';
const C5_ZB_FW = '/firmware/esp32sc-c5-zigbee-switch.bin';
const H2_OT_FW = '/firmware/esp32sc-h2-thread-otcli.bin';
const H2_ZB_FW = '/firmware/esp32sc-h2-zigbee-switch.bin';
// S31: IDF v6.1 (fff9895c) ot_cli for esp32s31, merged in-lane; native boot
// to `esp32s31>` + mainloop proven on esp32sim-s31 --board none
// --console usb, then rebuilt UART-console for serialInput. See
// public/firmware/esp32s31-thread-NOTICE.txt. Zigbee S31: ESP-Zigbee-SDK v2
// (esp-zigbee-lib 2.1.1 ships lib/esp32s31; the 1.x ZBOSS line never did) +
// engine efuse-MAC fix 1b23accf, bridge pin e31297db (repin-17; cell
// re-verified PASS on the official pin, see NOTICE).
const S31_OT_FW = '/firmware/esp32s31-thread-otcli.bin';
const S31_ZB_FW = '/firmware/esp32s31-zigbee-light.bin';

async function setupPage(page) {
  page.on('pageerror', (e) => console.log('VIRT_PAGEERROR:', String(e.message || e).slice(0, 300)));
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

const circuit = (fw, type = 'openhw-esp32c6') => ({
  components: [{
    id: 'board1', type, x: 100, y: 100,
    attrs: { firmware: fw },
  }],
  wires: [],
  code: '// fixed IDF firmware (FIXEDBIN)',
});

test.describe('IDF Thread/Zigbee guest boot on C6 (browser)', () => {
  test.setTimeout(900000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  // NOTE on evidence sources: run()'s returned `serial` is capped to the
  // first ~4k chars (boot banner region) even though its needle check
  // runs over the full guest stream page-side — measured 2026-12-14 on
  // this pin (verdict.serial ends at app_init while pass=true on a
  // steering needle). Exact-line asserts therefore read the snapshot
  // serialText (the diag-spec pattern), and full dumps land in files.
  // The serial tap also duplicates lines (POWERON x2 for one boot), so
  // the no-boot-loop guard is count<=2 plus no Guru Meditation, not ==1.
  // Tap duplication also interleaves echo fragments ('ot sot statetate'),
  // so command/answer adjacency is asserted on the answer pair itself
  // (disabled[\r\n]+Done), never on the echo.

  test('OpenThread ot_cli boots to console and answers ot state/version', async ({ page }) => {
    const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), circuit(OT_FW));
    expect(setup.ok).toBe(true);
    let runDone = false;
    const runP = page.evaluate(() => window.OpenHWE2E.run({
      forMs: 300000, serialNeedle: 'openthread-esp32/', telemetryMode: 'detail',
    })).finally(() => { runDone = true; });
    // Drive the ESP console like the native --inject-on chain: ot state
    // first, then ot version after its answer. Re-inject until the guest
    // answers (a single early inject can land while the IDF console is
    // still in its terminal-probe phase and be dropped); re-running
    // 'ot state'/'ot version' is idempotent, so repeats are safe.
    let stage = 0;
    let injects = 0;
    let lastInject = 0;
    const deadline = Date.now() + 240000;
    while (!runDone && Date.now() < deadline) {
      await page.waitForTimeout(2000);
      if (runDone) break;
      const serial = String((await page.evaluate(() => window.OpenHWE2E.snapshot()))?.serialText || '');
      const now = Date.now();
      if (stage === 0) {
        if (/disabled[\r\n]+Done/.test(serial)) { stage = 1; console.log('THREAD_STAGE1'); }
        else if (serial.includes('OpenThread attached to netif') && now - lastInject > 3000) {
          const r = await page.evaluate(() => window.OpenHWE2E.serialInput('ot state\n', 'board1'));
          console.log('THREAD_INJECT1', injects, JSON.stringify(r));
          injects++; lastInject = now;
        }
      } else if (stage === 1) {
        if (serial.includes('openthread-esp32/')) { stage = 2; console.log('THREAD_STAGE2'); }
        else if (now - lastInject > 3000) {
          const r = await page.evaluate(() => window.OpenHWE2E.serialInput('ot version\n', 'board1'));
          console.log('THREAD_INJECT2', injects, JSON.stringify(r));
          injects++; lastInject = now;
        }
      }
    }
    const verdict = await runP;
    const snapSerial = String((await page.evaluate(() => window.OpenHWE2E.snapshot()))?.serialText || '');
    dumpSerial('thread-serial.txt', snapSerial);
    dumpSerial('thread-verdict-serial.txt', verdict.serial);
    // Boot-region lines live in verdict.serial's first-4k window; the
    // rolling snapshot tail carries attached/answers. Assert each there.
    const bootSerial = String(verdict.serial || '');
    const poweron = (bootSerial.match(/rst:0x1 \(POWERON\)/g) || []).length;
    console.log('THREAD_BOOT_VERDICT', JSON.stringify({
      stage, injects, poweron, ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
      tail: snapSerial.slice(-500),
    }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(bootSerial).toContain('Project name:     esp_ot_cli');
    expect(snapSerial).toContain('OpenThread attached to netif');
    expect(snapSerial).toMatch(/disabled[\r\n]+Done/);
    expect(snapSerial).toContain('openthread-esp32/');
    expect(snapSerial).not.toContain('Guru Meditation');
    expect(bootSerial).not.toContain('Guru Meditation');
    expect(poweron).toBeLessThanOrEqual(2);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('Zigbee HA_on_off_switch boots, forms network, starts steering', async ({ page }) => {
    const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), circuit(ZB_FW));
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 120000, serialNeedle: 'Network steering started', telemetryMode: 'detail',
    }));
    const snapSerial = String((await page.evaluate(() => window.OpenHWE2E.snapshot()))?.serialText || '');
    dumpSerial('zigbee-serial.txt', snapSerial);
    dumpSerial('zigbee-verdict-serial.txt', verdict.serial);
    const bootSerial = String(verdict.serial || '');
    const poweron = (bootSerial.match(/rst:0x1 \(POWERON\)/g) || []).length;
    console.log('ZIGBEE_BOOT_VERDICT', JSON.stringify({
      poweron, ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
      tail: snapSerial.slice(-500),
    }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(bootSerial).toContain('Project name:     light_switch');
    expect(snapSerial).toContain('Initialize Zigbee stack');
    // Formed line: the duplicated tap interleaves copies mid-line at the
    // 'Channel:N, S' joint ('Channel:13, Sh Short Address'), so assert
    // the exact prefix through Channel, the exact 'Short Address' tail,
    // and cross-check PAN ID against the clean Network-open line.
    const formed = snapSerial.match(/Formed network successfully \(Extended PAN ID: ([0-9a-f:]+), PAN ID: (0x[0-9a-f]+), Channel:(\d+),/);
    expect(formed).not.toBeNull();
    expect(snapSerial).toContain('Short Address: 0x0000)');
    const netOpen = snapSerial.match(/Network\((0x[0-9a-f]+)\) is open for 180 seconds/);
    expect(netOpen?.[1]).toBe(formed[2]);
    expect(snapSerial).toContain('Network steering started');
    expect(snapSerial).not.toContain('Guru Meditation');
    expect(bootSerial).not.toContain('Guru Meditation');
    expect(poweron).toBeLessThanOrEqual(2);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });
});

// C5 twins of the C6 cells above (reproof2 lane, pin 3a8cd6c2 includes the
// engine C5 fixes from cac94192: BOOTLOADER_OFFSET_IN_FLASH=0x2000 merged
// layout + ModemBb PHY offsets). Same assert shapes; OT inject trigger is
// the esp32c5> console prompt (native evidence: prompt + ot version +
// formation to leader). Zigbee formed-network cross-checks as on C6
// (native PAN 0x4c17 ch13 — asserted via the formed/net-open PAN equality,
// not hardcoded).
test.describe('IDF Thread/Zigbee guest boot on C5 (browser)', () => {
  test.setTimeout(900000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  // Un-skipped repin-4 (reproof3, pin 9a705e38 via 0d804e8f ancestry
  // includes wafer fix 54f4ed2a + MODEM_BB-class PHY offsets). Was
  // BLOCKED-repin-4 on pin 3a8cd6c2: "chip revision check failed.
  // Required >= v1.0, found v0.0." loop (fix 54f4ed2a post-pin then).
  test('OpenThread ot_cli boots to esp32c5> prompt and answers ot state/version', async ({ page }) => {
    const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), circuit(C5_OT_FW, 'openhw-esp32c5'));
    expect(setup.ok).toBe(true);
    let runDone = false;
    const runP = page.evaluate(() => window.OpenHWE2E.run({
      forMs: 300000, serialNeedle: 'openthread-esp32/', telemetryMode: 'detail',
    })).finally(() => { runDone = true; });
    let stage = 0;
    let injects = 0;
    let lastInject = 0;
    const deadline = Date.now() + 240000;
    while (!runDone && Date.now() < deadline) {
      await page.waitForTimeout(2000);
      if (runDone) break;
      const serial = String((await page.evaluate(() => window.OpenHWE2E.snapshot()))?.serialText || '');
      const now = Date.now();
      if (stage === 0) {
        if (/disabled[\r\n]+Done/.test(serial)) { stage = 1; console.log('C5_THREAD_STAGE1'); }
        else if ((serial.includes('esp32c5>') || serial.includes('OpenThread attached to netif')) && now - lastInject > 3000) {
          const r = await page.evaluate(() => window.OpenHWE2E.serialInput('ot state\n', 'board1'));
          console.log('C5_THREAD_INJECT1', injects, JSON.stringify(r));
          injects++; lastInject = now;
        }
      } else if (stage === 1) {
        if (serial.includes('openthread-esp32/')) { stage = 2; console.log('C5_THREAD_STAGE2'); }
        else if (now - lastInject > 3000) {
          const r = await page.evaluate(() => window.OpenHWE2E.serialInput('ot version\n', 'board1'));
          console.log('C5_THREAD_INJECT2', injects, JSON.stringify(r));
          injects++; lastInject = now;
        }
      }
    }
    const verdict = await runP;
    const snapSerial = String((await page.evaluate(() => window.OpenHWE2E.snapshot()))?.serialText || '');
    dumpSerial('thread-c5-serial.txt', snapSerial);
    dumpSerial('thread-c5-verdict-serial.txt', verdict.serial);
    const bootSerial = String(verdict.serial || '');
    const poweron = (bootSerial.match(/rst:0x1 \(POWERON\)/g) || []).length;
    console.log('C5_THREAD_BOOT_VERDICT', JSON.stringify({
      stage, injects, poweron, ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
      tail: snapSerial.slice(-500),
    }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(bootSerial).toContain('Project name:     esp_ot_cli');
    expect(snapSerial).toContain('esp32c5>');
    expect(snapSerial).toMatch(/disabled[\r\n]+Done/);
    expect(snapSerial).toContain('openthread-esp32/');
    expect(snapSerial).not.toContain('Guru Meditation');
    expect(bootSerial).not.toContain('Guru Meditation');
    expect(poweron).toBeLessThanOrEqual(2);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('Zigbee HA_on_off_switch boots on C5, forms network, starts steering', async ({ page }) => {
    // Un-skipped repin-4 (pin 9a705e38 incl. wafer fix 54f4ed2a); was
    // BLOCKED on 3a8cd6c2 with the v0.0<v1.0 wafer loop.
    const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), circuit(C5_ZB_FW, 'openhw-esp32c5'));
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 120000, serialNeedle: 'Network steering started', telemetryMode: 'detail',
    }));
    const snapSerial = String((await page.evaluate(() => window.OpenHWE2E.snapshot()))?.serialText || '');
    dumpSerial('zigbee-c5-serial.txt', snapSerial);
    dumpSerial('zigbee-c5-verdict-serial.txt', verdict.serial);
    const bootSerial = String(verdict.serial || '');
    const poweron = (bootSerial.match(/rst:0x1 \(POWERON\)/g) || []).length;
    console.log('C5_ZIGBEE_BOOT_VERDICT', JSON.stringify({
      poweron, ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
      tail: snapSerial.slice(-500),
    }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(bootSerial).toContain('Project name:     light_switch');
    expect(snapSerial).toContain('Initialize Zigbee stack');
    const formed = snapSerial.match(/Formed network successfully \(Extended PAN ID: ([0-9a-f:]+), PAN ID: (0x[0-9a-f]+), Channel:(\d+),/);
    expect(formed).not.toBeNull();
    expect(snapSerial).toContain('Short Address: 0x0000)');
    const netOpen = snapSerial.match(/Network\((0x[0-9a-f]+)\) is open for 180 seconds/);
    expect(netOpen?.[1]).toBe(formed[2]);
    expect(snapSerial).toContain('Network steering started');
    expect(snapSerial).not.toContain('Guru Meditation');
    expect(bootSerial).not.toContain('Guru Meditation');
    expect(poweron).toBeLessThanOrEqual(2);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  // H2 twins authored repin-4 (reproof3): MODEM_BB mount (585996e5) is in
  // pin 9a705e38 (pwdet spin gone post-mount per engine evidence; benign
  // pll_cal lines may appear — assert prompt/formed lines, not absence of
  // cal warnings). Assert shapes mirror C5 above (esp32h2> prompt).
  test('OpenThread ot_cli boots to esp32h2> prompt and answers ot state/version', async ({ page }) => {
    const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), circuit(H2_OT_FW, 'openhw-esp32h2'));
    expect(setup.ok).toBe(true);
    let runDone = false;
    const runP = page.evaluate(() => window.OpenHWE2E.run({
      forMs: 300000, serialNeedle: 'openthread-esp32/', telemetryMode: 'detail',
    })).finally(() => { runDone = true; });
    let stage = 0;
    let injects = 0;
    let lastInject = 0;
    const deadline = Date.now() + 240000;
    while (!runDone && Date.now() < deadline) {
      await page.waitForTimeout(2000);
      if (runDone) break;
      const serial = String((await page.evaluate(() => window.OpenHWE2E.snapshot()))?.serialText || '');
      const now = Date.now();
      if (stage === 0) {
        if (/disabled[\r\n]+Done/.test(serial)) { stage = 1; console.log('H2_THREAD_STAGE1'); }
        else if ((serial.includes('esp32h2>') || serial.includes('OpenThread attached to netif')) && now - lastInject > 3000) {
          const r = await page.evaluate(() => window.OpenHWE2E.serialInput('ot state\n', 'board1'));
          console.log('H2_THREAD_INJECT1', injects, JSON.stringify(r));
          injects++; lastInject = now;
        }
      } else if (stage === 1) {
        if (serial.includes('openthread-esp32/')) { stage = 2; console.log('H2_THREAD_STAGE2'); }
        else if (now - lastInject > 3000) {
          const r = await page.evaluate(() => window.OpenHWE2E.serialInput('ot version\n', 'board1'));
          console.log('H2_THREAD_INJECT2', injects, JSON.stringify(r));
          injects++; lastInject = now;
        }
      }
    }
    const verdict = await runP;
    const snapSerial = String((await page.evaluate(() => window.OpenHWE2E.snapshot()))?.serialText || '');
    dumpSerial('thread-h2-serial.txt', snapSerial);
    dumpSerial('thread-h2-verdict-serial.txt', verdict.serial);
    const bootSerial = String(verdict.serial || '');
    const poweron = (bootSerial.match(/rst:0x1 \(POWERON\)/g) || []).length;
    console.log('H2_THREAD_BOOT_VERDICT', JSON.stringify({
      stage, injects, poweron, ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
      tail: snapSerial.slice(-500),
    }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(bootSerial).toContain('Project name:     esp_ot_cli');
    expect(snapSerial).toContain('esp32h2>');
    expect(snapSerial).toMatch(/disabled[\r\n]+Done/);
    expect(snapSerial).toContain('openthread-esp32/');
    expect(snapSerial).not.toContain('Guru Meditation');
    expect(bootSerial).not.toContain('Guru Meditation');
    expect(poweron).toBeLessThanOrEqual(2);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('Zigbee HA_on_off_switch boots on H2, forms network, starts steering', async ({ page }) => {
    const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), circuit(H2_ZB_FW, 'openhw-esp32h2'));
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 120000, serialNeedle: 'Network steering started', telemetryMode: 'detail',
    }));
    const snapSerial = String((await page.evaluate(() => window.OpenHWE2E.snapshot()))?.serialText || '');
    dumpSerial('zigbee-h2-serial.txt', snapSerial);
    dumpSerial('zigbee-h2-verdict-serial.txt', verdict.serial);
    const bootSerial = String(verdict.serial || '');
    const poweron = (bootSerial.match(/rst:0x1 \(POWERON\)/g) || []).length;
    console.log('H2_ZIGBEE_BOOT_VERDICT', JSON.stringify({
      poweron, ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
      tail: snapSerial.slice(-500),
    }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(bootSerial).toContain('Project name:     light_switch');
    expect(snapSerial).toContain('Initialize Zigbee stack');
    const formed = snapSerial.match(/Formed network successfully \(Extended PAN ID: ([0-9a-f:]+), PAN ID: (0x[0-9a-f]+), Channel:(\d+),/);
    expect(formed).not.toBeNull();
    expect(snapSerial).toContain('Short Address: 0x0000)');
    const netOpen = snapSerial.match(/Network\((0x[0-9a-f]+)\) is open for 180 seconds/);
    expect(netOpen?.[1]).toBe(formed[2]);
    expect(snapSerial).toContain('Network steering started');
    expect(snapSerial).not.toContain('Guru Meditation');
    expect(bootSerial).not.toContain('Guru Meditation');
    expect(poweron).toBeLessThanOrEqual(2);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });
});

// S31 twins (sweep-D1 completion, pin 2c2f2aa2): IDF v6.1 ot_cli built for
// esp32s31 (2 MiB flash sdkconfig, bare 'esp32s31' runner preset — no
// mosaico attr needed), console on UART0 (guest rebuilt with
// CONFIG_ESP_CONSOLE_UART_DEFAULT so serialInput drives it; the USB-SJ
// console build booted but could not receive serialInput). Native proof
// 'OpenThread enter mainloop'. Zigbee: HA_on_off_light coordinator (IDF
// v6.1 example, ESP-Zigbee-SDK v2 ezb_* API) — the HA_on_off_switch example
// is an end device in v2 and cannot form a network alone (see NOTICE).
test.describe('IDF Thread guest boot on S31 (browser)', () => {
  test.setTimeout(900000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  test('OpenThread ot_cli boots to esp32s31> prompt and answers ot state/version', async ({ page }) => {
    const s31Circuit = {
      components: [{
        id: 'board1', type: 'openhw-esp32s31', x: 100, y: 100,
        attrs: { firmware: S31_OT_FW },
      }],
      wires: [],
      code: '// fixed IDF firmware (FIXEDBIN)',
    };
    const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), s31Circuit);
    expect(setup.ok).toBe(true);
    let runDone = false;
    const runP = page.evaluate(() => window.OpenHWE2E.run({
      forMs: 300000, serialNeedle: 'OpenThread enter mainloop', telemetryMode: 'detail',
    })).finally(() => { runDone = true; });
    let stage = 0;
    let injects = 0;
    let lastInject = 0;
    const deadline = Date.now() + 240000;
    while (!runDone && Date.now() < deadline) {
      await page.waitForTimeout(2000);
      if (runDone) break;
      const serial = String((await page.evaluate(() => window.OpenHWE2E.snapshot()))?.serialText || '');
      const now = Date.now();
      if (stage === 0) {
        if (/disabled[\r\n]+Done/.test(serial)) { stage = 1; console.log('S31_THREAD_STAGE1'); }
        else if ((serial.includes('esp32s31>') || serial.includes('OpenThread attached to netif')) && now - lastInject > 3000) {
          const r = await page.evaluate(() => window.OpenHWE2E.serialInput('ot state\n', 'board1'));
          console.log('S31_THREAD_INJECT1', injects, JSON.stringify(r));
          injects++; lastInject = now;
        }
      } else if (stage === 1) {
        if (serial.includes('openthread-esp32/')) { stage = 2; console.log('S31_THREAD_STAGE2'); }
        else if (now - lastInject > 3000) {
          const r = await page.evaluate(() => window.OpenHWE2E.serialInput('ot version\n', 'board1'));
          console.log('S31_THREAD_INJECT2', injects, JSON.stringify(r));
          injects++; lastInject = now;
        }
      }
    }
    const verdict = await runP;
    const snapSerial = String((await page.evaluate(() => window.OpenHWE2E.snapshot()))?.serialText || '');
    dumpSerial('thread-s31-serial.txt', snapSerial);
    dumpSerial('thread-s31-verdict-serial.txt', verdict.serial);
    const bootSerial = String(verdict.serial || '');
    const poweron = (bootSerial.match(/rst:0x1 \(POWERON\)/g) || []).length;
    console.log('S31_THREAD_BOOT_VERDICT', JSON.stringify({
      stage, injects, poweron, ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
      tail: snapSerial.slice(-500),
    }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(bootSerial).toContain('Project name:     esp_ot_cli');
    expect(snapSerial).toContain('esp32s31>');
    expect(snapSerial).toContain('OpenThread attached to netif');
    expect(snapSerial).toMatch(/disabled[\r\n]+Done/);
    expect(snapSerial).toContain('openthread-esp32/');
    expect(snapSerial).not.toContain('Guru Meditation');
    expect(bootSerial).not.toContain('Guru Meditation');
    expect(poweron).toBeLessThanOrEqual(2);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('Zigbee HA_on_off_light boots on S31, forms network, completes steering', async ({ page }) => {
    const s31ZbCircuit = {
      components: [{
        id: 'board1', type: 'openhw-esp32s31', x: 100, y: 100,
        attrs: { firmware: S31_ZB_FW },
      }],
      wires: [],
      code: '// fixed IDF firmware (FIXEDBIN)',
    };
    const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), s31ZbCircuit);
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 120000, serialNeedle: 'Network steering completed', telemetryMode: 'detail',
    }));
    const snapSerial = String((await page.evaluate(() => window.OpenHWE2E.snapshot()))?.serialText || '');
    dumpSerial('zigbee-s31-serial.txt', snapSerial);
    dumpSerial('zigbee-s31-verdict-serial.txt', verdict.serial);
    const bootSerial = String(verdict.serial || '');
    const poweron = (bootSerial.match(/rst:0x1 \(POWERON\)/g) || []).length;
    console.log('S31_ZIGBEE_BOOT_VERDICT', JSON.stringify({
      poweron, ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
      tail: snapSerial.slice(-500),
    }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(bootSerial).toContain('Project name:     light_bulb');
    expect(snapSerial).toContain('Initialize Zigbee stack');
    // Formed line (SDK v2 format, vs the v1.x Extended-PAN form on C6/C5/H2):
    // the duplicated tap interleaves copies mid-line (observed at the PAN ID
    // joint), so assert the exact prefix through the PAN ID, the exact
    // short-address tail, and cross-check PAN ID against the Network-open line.
    const formed = snapSerial.match(/Formed network successfully: PAN ID\((0x[0-9a-f]+)/);
    expect(formed).not.toBeNull();
    expect(snapSerial).toContain('Short Address(0x0000)');
    const netOpen = snapSerial.match(/Network\((0x[0-9a-f]+)\) is open for 180 seconds/);
    expect(netOpen?.[1]).toBe(formed[1]);
    expect(snapSerial).toContain('Network steering completed');
    expect(snapSerial).not.toContain('Guru Meditation');
    expect(bootSerial).not.toContain('Guru Meditation');
    expect(poweron).toBeLessThanOrEqual(2);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });
});
