// Browser warmup: load /simulator once so vite's dep optimizer settles
// (a cold optimizer reload destroyed the page context mid-test:
// "optimized dependencies changed. reloading" -> Execution context
// was destroyed). Harmless load, closes its own browser.
import { chromium } from 'playwright';

const base = process.env.PW_BASE_URL || 'http://127.0.0.1:5247';
const browser = await chromium.launch();
const page = await browser.newPage();
await page.goto(`${base}/simulator`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 90000 }).catch(() => {});
await page.waitForTimeout(8000);
await browser.close();
console.log('WARMUP DONE');
